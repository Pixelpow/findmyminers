import { useState, useEffect, useMemo, useCallback } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import {
  Pause,
  Play,
  Square,
  Search,
  Radar,
  RefreshCw,
  ChevronUp,
  ChevronDown,
  Dices,
  Plus,
  X,
  Trash2,
  Zap,
  PlugZap,
  Thermometer,
  ServerCrash,
  CalendarX,
  Cpu,
} from 'lucide-react';
import { buildFleetRecommendations } from '@/lib/advisor';
import { TIER_META, type OcTier } from '@/lib/overclock';
import { formatDiff, formatTime, fmtCompact, fmtEur } from '@/lib/format';
import { feedItems, feedText, isStale, PROBLEM_TYPES, type AlertEvent } from '@/lib/alert-feed';
import { useSmartPolling, getPollCache, setPollCache, onConfigChanged } from '@/lib/use-smart-polling';
import { useToast } from '@/components/ToastProvider';
import { useT, useLang } from '@/lib/i18n';
import { Hint, AnimatedNumber, useDialog } from '@/components/ui';
import { useTheme } from '@/lib/theme';
import { Sparkline, TempValue, TimeChart, niceScale, useTouchTips, type ChartMarker } from '@/components/charts';
import {
  RANGE_OPTIONS,
  bucketLabel,
  clockLabel,
  distinctNames,
  eventLabel,
  isLongRange,
  meanOf,
  present,
  useFleetHistory,
  type FleetHistory,
  type HistoryRange,
} from '@/lib/use-fleet-history';
import { TEMP_CRIT_C, TEMP_WARN_C, tempLevel } from '@/lib/temperature';
import { AvailabilityBar, computeAvailability } from '@/components/availability';
import { CoinLogo, COIN_NAMES, coinOfPool, type Coin } from '@/components/CoinLogo';
import { detectMinerModel } from '@/lib/miner-models';
import FirmwareBadge, { useFirmwareStatuses } from '@/components/FirmwareBadge';
import { FirmwareSeriesButton, FirmwareSeriesDialog, useFirmwareSeries } from '@/components/FirmwareSeries';

/**
 * Modele affiche sous le nom de chaque mineur : la fiche reconnue (« Bitaxe
 * Gamma 601 ») ou, a defaut, ce que le firmware declare. Toujours affiche :
 * le masquer quand il egalait le nom donnait des lignes inegales, et cachait
 * qu'un nom ne correspondait plus a la machine (IP echangees).
 */
function modelLabelOf(miner: { model?: string; chipType?: string }): string {
  return detectMinerModel({ model: miner.model, chipType: miner.chipType })?.label ?? miner.model ?? '';
}
import { UndoTuningButton } from '@/components/undo-tuning';
import { analyseChips, ERROR_RATE_ALERT_PCT, ERROR_RATE_WARN_PCT, type ChipReport } from '@/lib/chip-health';
import { rejectPctLabel, rejectTone, shareStats } from '@/lib/shares';

/** Couleur des partages refuses (lib/shares). */
const REJECT_TONE_CLASS = { ok: 'text-slate-400', warn: 'text-amber-400', bad: 'text-rose-400' } as const;

/** Onglets de l'historique : une courbe a la fois, a la periode choisie. */
const HISTORY_TABS = [
  { id: 'hashrate', fr: 'Hashrate', en: 'Hashrate' },
  { id: 'temp', fr: 'Températures', en: 'Temperatures' },
  { id: 'energy', fr: 'Énergie', en: 'Energy' },
] as const;
type HistoryTab = typeof HISTORY_TABS[number]['id'];

type FleetMiner = {
  id: string;
  name: string;
  /** Cout d'electricite par jour, au tarif en cours (serveur). */
  profitability?: { dailyElecCostEur?: number } | null;
  group?: string;
  model?: string;
  chipType?: string;
  ip?: string;
  online: boolean;
  poolUrl?: string;
  protocol?: string;
  managedBy?: 'direct' | 'agent';
  latest?: {
    ts?: number;
    hashrateTHs?: number;
    tempAvg?: number;
    tempMax?: number;
    powerW?: number;
    poolAlive?: boolean;
    bestShare?: number;
    accepted?: number;
    rejected?: number;
    stale?: number;
  } | null;
  stats?: {
    healthScore?: number;
    uptimeRatio?: number;
    avgHashrate24h?: number;
  } | null;
  fanRpm?: number;
  uptimeSeconds?: number;
  /** Niveau sonore publie par le firmware, en decibels. */
  noisedB?: number;
  /** Monnaie minee et son sigle, reconnus par le serveur (lib/coins). */
  coin?: Coin;
  coinTicker?: string;
  powerMode?: 'mining' | 'idle' | 'stopped';
  /** Puce en pause (AxeOS 2.15+) ; absent quand le firmware ne sait pas s'arreter. */
  miningPaused?: boolean;
  /** Carte coupee (firmware NerdQAxe : commande d'arret ou surchauffe) ; absent ailleurs. */
  shutdown?: boolean;
  /** Detail par puce de la derniere mesure (lib/chip-health). */
  chips?: ChipReport | null;
  frequencyMHz?: number;
  coreVoltageMV?: number;
  sparkline24h?: number[];
};

type FleetData = {
  fleet: FleetMiner[];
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
  crypto?: { btcPriceEur?: number; btcPriceUsd?: number; difficulty?: number; bchDifficulty?: number | null };
  config?: { elecCostEurKwh?: number; poolFeePct?: number; showProfitability?: boolean };
};

// Monnaie minee par un pool (la loterie en depend) et son logo : components/CoinLogo.
const COIN_LABELS = COIN_NAMES;

/** Cout reel de l'electricite (/api/miner/energy). */
type EnergyTotals = { kwh: number; eur: number; estimatedKwh: number };
type EnergyReport = {
  tariff: { id: string; offer: string; offerEn: string; discountPct: number; offPeakAssumed: boolean; redDayIdleMissing?: boolean };
  today: EnergyTotals;
  month: EnergyTotals;
};

const FEED_TONES: Record<string, { label: string; labelEn: string; chip: string; dot: string }> = {
  offline: { label: 'HORS LIGNE', labelEn: 'OFFLINE', chip: 'bg-rose-500/10 text-rose-400 border-rose-500/20', dot: 'bg-rose-500 dot-glow-rose' },
  'pool-down': { label: 'POOL HS', labelEn: 'POOL DOWN', chip: 'bg-rose-500/10 text-rose-400 border-rose-500/20', dot: 'bg-rose-500 dot-glow-rose' },
  thermal: { label: 'THERMIQUE', labelEn: 'THERMAL', chip: 'bg-amber-500/10 text-amber-500 border-amber-500/20', dot: 'bg-amber-500 dot-glow-amber' },
  'hashrate-drop': { label: 'HASHRATE', labelEn: 'HASHRATE', chip: 'bg-amber-500/10 text-amber-500 border-amber-500/20', dot: 'bg-amber-500 dot-glow-amber' },
  anomaly: { label: 'ANOMALIE', labelEn: 'ANOMALY', chip: 'bg-btc-500/10 text-btc-500 border-btc-500/20', dot: 'bg-btc-500 dot-glow-btc' },
  'chip-errors': { label: 'ERREURS PUCE', labelEn: 'CHIP ERRORS', chip: 'bg-amber-500/10 text-amber-500 border-amber-500/20', dot: 'bg-amber-500 dot-glow-amber' },
  'chip-weak': { label: 'PUCE FAIBLE', labelEn: 'WEAK CHIP', chip: 'bg-amber-500/10 text-amber-500 border-amber-500/20', dot: 'bg-amber-500 dot-glow-amber' },
  'chip-hot': { label: 'PUCE CHAUDE', labelEn: 'HOT CHIP', chip: 'bg-rose-500/10 text-rose-400 border-rose-500/20', dot: 'bg-rose-500 dot-glow-rose' },
  maintenance: { label: 'MAINTENANCE', labelEn: 'MAINTENANCE', chip: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20', dot: 'bg-emerald-500 dot-glow-emerald' },
  'daily-report': { label: 'SYSTÈME', labelEn: 'SYSTEM', chip: 'bg-slate-500/10 text-slate-400 border-slate-500/20', dot: 'bg-slate-500' },
  'weekly-report': { label: 'BILAN', labelEn: 'REPORT', chip: 'bg-slate-500/10 text-slate-400 border-slate-500/20', dot: 'bg-slate-500' },
  'monthly-report': { label: 'BILAN', labelEn: 'REPORT', chip: 'bg-slate-500/10 text-slate-400 border-slate-500/20', dot: 'bg-slate-500' },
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

/** Valeurs speciales du filtre de groupe : tous les mineurs, ou ceux sans groupe. */
const ALL_GROUPS = '';
const NO_GROUP = '\u0000none';

type SortKey = 'name' | 'hashrate' | 'temp' | 'power' | 'efficiency' | 'health';

/** Tranches d'historique demandees : une toutes les 10 min sur 12 h. */
const HISTORY_POINTS = 72;

/**
 * Pastille d'etat d'une ligne du tableau. La sante y tient (un score de 95 a
 * 100 sur toute la flotte ne meritait pas une colonne) : vert quand tout va
 * bien, gris en veille, ambre a surveiller, rouge a traiter. L'orange de
 * Bitcoin, avant, faisait lire une alerte sur une machine saine.
 */
function minerStatus(miner: FleetMiner, t: (fr: string, en: string) => string): { dot: string; label: string } {
  if (!miner.online) return { dot: 'bg-slate-600', label: t('Hors ligne', 'Offline') };
  const health = miner.stats?.healthScore || 0;
  const level = tempLevel(miner.latest?.tempAvg || 0);
  const withScore = (state: string) => (health > 0 ? `${state} · ${t('santé', 'health')} ${health}/100` : state);
  if (level === 'crit') return { dot: 'bg-rose-500 dot-glow-rose', label: withScore(t('Température critique', 'Critical temperature')) };
  // Une veille voulue n'est pas une panne, meme si le hashrate tombe a zero.
  // Elle arrete la puce (pause AxeOS 2.15+), coupe la carte (NerdQAxe) ou, a
  // defaut, la ralentit.
  if (miner.powerMode === 'idle' || miner.powerMode === 'stopped') {
    const state = miner.powerMode === 'idle' ? t('En veille', 'Idle') : t('Arrêté', 'Stopped');
    const how = miner.miningPaused
      ? t('puce arrêtée', 'chip stopped')
      : miner.shutdown
        ? t('carte coupée', 'board off')
        : miner.miningPaused === undefined && miner.shutdown === undefined ? t('ralenti au minimum', 'slowed to the minimum') : '';
    return { dot: 'bg-slate-400', label: how ? `${state} · ${how}` : state };
  }
  // Un NerdQAxe coupe sa carte de lui-meme quand il surchauffe.
  if (miner.shutdown) return { dot: 'bg-rose-500 dot-glow-rose', label: t('Arrêté par le mineur (surchauffe ?)', 'Stopped by the miner (overheating?)') };
  if (miner.miningPaused) return { dot: 'bg-slate-400', label: t('En pause sur le mineur', 'Paused on the miner') };
  if (health > 0 && health < 70) return { dot: 'bg-rose-500 dot-glow-rose', label: withScore(t('À vérifier', 'Needs a check')) };
  if (level === 'warn') return { dot: 'bg-amber-500 dot-glow-amber', label: withScore(t('Température à surveiller', 'Temperature to watch')) };
  if (health > 0 && health < 90) return { dot: 'bg-amber-500 dot-glow-amber', label: withScore(t('À surveiller', 'To watch')) };
  return { dot: 'bg-emerald-500 dot-glow-emerald', label: withScore(t('En bon état', 'Healthy')) };
}

/**
 * Hashrate d'une ligne, toujours en TH/s : « 929.4 GH/s » a cote de
 * « 3.79 TH/s » obligeait a convertir de tete pour comparer.
 */
function thsLabel(ths: number): string {
  return ths > 0 && ths < 0.005 ? '< 0.01' : ths.toFixed(2);
}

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

/**
 * Deuxieme toucher attendu : dit en toutes lettres. Une icone qui rougit
 * seule ne se remarquait pas, et le bouton semblait ne rien faire.
 */
function ConfirmHint({ text }: { text: string }) {
  return <span className="ml-1 pr-0.5 text-[11px] font-sans font-semibold whitespace-nowrap">{text}</span>;
}

/** Le temps de toucher une seconde fois. */
const CONFIRM_WINDOW_MS = 4000;

function PowerButton({ miner, onChange }: { miner: FleetMiner; onChange: (m: FleetMiner, mode: 'mining' | 'idle' | 'stopped') => Promise<void> }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const mode = miner.powerMode || 'mining';
  // Pause ou arret decides sur le mineur lui-meme : le bouton les leve.
  const pausedOnMiner = mode === 'mining' && (miner.miningPaused === true || miner.shutdown === true);
  const next = pausedOnMiner ? 'mining' : mode === 'mining' ? 'idle' : mode === 'idle' ? 'stopped' : 'mining';

  const label = confirm
    ? next === 'idle'
      ? t(`Toucher encore pour mettre ${miner.name} en veille`, `Tap again to set ${miner.name} idle`)
      : t(`Toucher encore pour arrêter ${miner.name}`, `Tap again to stop ${miner.name}`)
    : pausedOnMiner
      ? miner.shutdown
        ? t(`${miner.name} arrêté par le mineur — toucher pour le redémarrer`, `${miner.name} stopped by the miner — tap to restart it`)
        : t(`${miner.name} en pause sur le mineur — toucher pour reprendre`, `${miner.name} paused on the miner — tap to resume`)
      : mode === 'mining'
        ? t(`Mettre ${miner.name} en veille`, `Set ${miner.name} idle`)
        : mode === 'idle'
          ? t(`${miner.name} en veille — toucher pour arrêter`, `${miner.name} idle — tap to stop`)
          : t(`${miner.name} arrêté — toucher pour reprendre`, `${miner.name} stopped — tap to resume`);

  const tone = confirm
    ? 'text-rose-400 bg-rose-500/10 border border-rose-500/30'
    : pausedOnMiner
      ? 'text-rose-400 hover:text-emerald-400'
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
          setTimeout(() => setConfirm(false), CONFIRM_WINDOW_MS);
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
      {pausedOnMiner ? <Play className="w-3.5 h-3.5" /> : mode === 'mining' ? <Pause className="w-3.5 h-3.5" /> : mode === 'idle' ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
      {confirm && <ConfirmHint text={next === 'idle' ? t('Veille ?', 'Idle?') : t('Arrêt ?', 'Stop?')} />}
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
      setTimeout(() => setConfirm(false), CONFIRM_WINDOW_MS);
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
      {confirm && <ConfirmHint text={t('Redémarrer ?', 'Reboot?')} />}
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
      setTimeout(() => setConfirm(false), CONFIRM_WINDOW_MS);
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
      {confirm && <ConfirmHint text={t('Retirer ?', 'Remove?')} />}
    </button>
  );
}

/** Duree lisible : « 45 min », « 9 h », « 9 h 05 », « 2 j 3 h ». */
function spanLabel(ms: number, t: (fr: string, en: string) => string): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest ? `${hours} h ${String(rest).padStart(2, '0')}` : `${hours} h`;
  return t(`${Math.floor(hours / 24)} j ${hours % 24} h`, `${Math.floor(hours / 24)} d ${hours % 24} h`);
}

/**
 * Ecart d'une valeur a sa moyenne sur la periode. La fleche porte le sens,
 * sa couleur dit si c'est une bonne nouvelle ; le texte reste neutre.
 */
function Delta({ value, upIsGood, suffix }: { value: number | null; upIsGood: boolean; suffix: string }) {
  if (value == null || !Number.isFinite(value)) return null;
  const up = value >= 0;
  const color = Math.abs(value) < 1 ? undefined : up === upIsGood ? 'var(--success)' : 'var(--warning)';
  return (
    <div className="mt-2 flex items-center gap-1.5 text-[12px] text-slate-400">
      <span aria-hidden="true" style={{ color }}>{up ? '▲' : '▼'}</span>
      {up ? '+' : ''}{value.toFixed(1)} % {suffix}
    </div>
  );
}

/**
 * Age de la derniere mesure. Un chiffre affiche sans son age ne dit pas s'il
 * est encore vrai : au-dela d'une minute, le point passe a l'ambre.
 */
function Freshness({ measuredAt }: { measuredAt: number }) {
  const t = useT();
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, []);
  if (now === null || !measuredAt) return null;
  const age = Math.max(0, Math.round((now - measuredAt) / 1000));
  const text = age < 60
    ? t(`Mesuré il y a ${age} s`, `Measured ${age} s ago`)
    : age < 3600
      ? t(`Dernière mesure il y a ${Math.floor(age / 60)} min`, `Last measurement ${Math.floor(age / 60)} min ago`)
      : t('Aucune mesure récente', 'No recent measurement');
  return (
    <span className="inline-flex items-center gap-2 text-[12px] text-slate-400 whitespace-nowrap">
      <span className={`w-2 h-2 rounded-full ${age < 60 ? 'bg-emerald-500' : 'bg-amber-500'}`} aria-hidden="true" />
      {text}
    </span>
  );
}

/**
 * Energie facturee : les kWh du jour et du mois, et ce qui fait leur prix
 * (offre, heures creuses, couleur Tempo). Le montant en euros, lui, est sous
 * l'indicateur Consommation : il n'est dit qu'une fois.
 */
function EnergyBill({ energy }: { energy: EnergyReport }) {
  const t = useT();
  const { lang } = useLang();
  const { today, month, tariff } = energy;
  const average = month.kwh > 0 ? month.eur / month.kwh : null;
  const estimatedShare = month.kwh > 0 ? month.estimatedKwh / month.kwh : 0;
  const notes = [
    lang === 'fr' ? tariff.offer : tariff.offerEn,
    tariff.discountPct ? t(`remise de ${tariff.discountPct} % incluse`, `${tariff.discountPct}% discount included`) : null,
    average !== null ? t(`prix moyen payé €${average.toFixed(4)}/kWh`, `average price paid €${average.toFixed(4)}/kWh`) : null,
    tariff.offPeakAssumed ? t('heures creuses supposées de 22 h à 6 h', 'off-peak hours assumed 10 pm–6 am') : null,
    estimatedShare >= 0.01
      ? t(`${Math.round(estimatedShare * 100)} % des kWh au prix moyen (couleur Tempo inconnue)`, `${Math.round(estimatedShare * 100)}% of kWh at the average price (Tempo colour unknown)`)
      : null,
  ].filter(Boolean);
  return (
    <div className="mt-3 pt-3 border-t border-white/[0.07]">
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
        <div className="kicker-sm">{t('Énergie facturée', 'Billed energy')}</div>
        <div className="text-[12px] text-slate-400">
          <span className="num-sub text-slate-100">{today.kwh.toFixed(today.kwh >= 10 ? 1 : 2)} kWh</span> {t('aujourd’hui', 'today')}
        </div>
        <div className="text-[12px] text-slate-400">
          <span className="num-sub text-slate-100">{month.kwh.toFixed(month.kwh >= 100 ? 0 : 1)} kWh</span> {t('depuis le 1er du mois', 'since the 1st of the month')}
        </div>
      </div>
      <p className="mt-1.5 text-[11px] text-slate-500 leading-relaxed">{notes.join(' · ')}</p>
    </div>
  );
}

/**
 * Ce que disent les puces d'un mineur, en une etiquette : trop d'erreurs, une
 * puce ou un domaine qui faiblit, une puce chaude. Rien quand tout va bien, ou
 * quand le firmware ne publie pas ce detail.
 */
type ChipTrouble = {
  kind: 'hot' | 'weak' | 'errors';
  level: 'warn' | 'high';
  label: [string, string];
  detail: [string, string];
};

function chipTrouble(miner: FleetMiner): ChipTrouble | null {
  if (!miner.online || (miner.powerMode ?? 'mining') !== 'mining') return null;
  const analysis = analyseChips(miner.chips, TEMP_CRIT_C);
  if (!analysis) return null;
  const pct = analysis.errorRatePct;
  if (analysis.chips.some((chip) => chip.hot)) {
    return { kind: 'hot', level: 'high', label: ['puce chaude', 'hot chip'], detail: ['Une puce chauffe plus que ses voisines, ou dépasse le seuil critique.', 'A chip runs hotter than its neighbours, or above the critical threshold.'] };
  }
  if (analysis.chips.some((chip) => chip.weak || chip.weakDomains.length)) {
    return { kind: 'weak', level: 'warn', label: ['puce faible', 'weak chip'], detail: ['Une puce ou un de ses domaines produit nettement moins que les autres.', 'A chip or one of its domains produces clearly less than the others.'] };
  }
  if (pct !== undefined && pct >= ERROR_RATE_WARN_PCT) {
    const rounded = pct.toFixed(pct >= 10 ? 0 : 1);
    return {
      kind: 'errors',
      level: pct >= ERROR_RATE_ALERT_PCT ? 'high' : 'warn',
      label: [`${rounded} % err.`, `${rounded}% err.`],
      detail: [
        `${pct.toFixed(1)} % d'erreurs sur ses puces (repère : sous ${ERROR_RATE_WARN_PCT} % normal, alerte au-delà de ${ERROR_RATE_ALERT_PCT} %).`,
        `${pct.toFixed(1)}% chip errors (guide: under ${ERROR_RATE_WARN_PCT}% normal, alert above ${ERROR_RATE_ALERT_PCT}%).`,
      ],
    };
  }
  return null;
}

/** L'etiquette des puces dans la ligne d'un mineur. */
function ChipBadge({ miner }: { miner: FleetMiner }) {
  const t = useT();
  const trouble = chipTrouble(miner);
  if (!trouble) return null;
  const tone = trouble.level === 'high'
    ? 'bg-rose-500/10 text-rose-400 border-rose-500/25'
    : 'bg-amber-500/10 text-amber-400 border-amber-500/25';
  return (
    <span title={t(...trouble.detail)} className={`inline-flex items-center gap-1 text-[11px] font-mono px-1 rounded border shrink-0 ${tone}`}>
      <Cpu className="w-3 h-3" aria-hidden="true" />{t(...trouble.label)}
    </span>
  );
}

type Attention = {
  down: Array<{ id: string; name: string; since: number | null }>;
  hot: Array<{ id: string; name: string; temp: number }>;
  poolDown: Array<{ id: string; name: string }>;
  /** Puces en difficulte : trop d'erreurs (au-dela du seuil d'alerte), puce faible ou chaude. */
  chips: Array<{ id: string; name: string; trouble: ChipTrouble }>;
  /** Mineurs muets tombes ensemble : une cause commune. */
  together: boolean;
  since: number | null;
};

/**
 * Bandeau « À traiter » : ce qui demande une action maintenant, dit en clair,
 * avant les chiffres. Plusieurs mineurs muets en même temps, c'est presque
 * toujours une seule cause : le bandeau le dit, au lieu de neuf lignes.
 */
function AttentionBanner({
  attention,
  nameOf,
  reference,
  redDayIdle,
  onShow,
}: {
  attention: Attention;
  nameOf: (id: string, fallback: string) => string;
  /** Derniere mesure : sert a dater sans lire l'horloge pendant le rendu. */
  reference: number;
  /** Tarif « arret les jours rouges » sans la veille Tempo qui le realise. */
  redDayIdle: boolean;
  onShow: () => void;
}) {
  const t = useT();
  const { lang } = useLang();
  const { down, hot, poolDown, chips } = attention;
  // Le jour s'ajoute quand la panne a commence un autre jour.
  const at = (ts: number) => clockLabel(ts, lang, new Date(ts).toDateString() !== new Date(reference || ts).toDateString());
  const list = (items: Array<{ id: string; name: string }>) => {
    const names = items.map((m) => nameOf(m.id, m.name));
    return names.length > 4
      ? t(`${names.slice(0, 4).join(', ')} et ${names.length - 4} autres`, `${names.slice(0, 4).join(', ')} and ${names.length - 4} more`)
      : names.join(', ');
  };
  const severe = down.length > 0 || hot.length > 0;
  // Une ligne par probleme : son etiquette, sa phrase, son bouton. Sur
  // telephone, le bouton passe sous la phrase.
  const lineClass = 'flex flex-wrap items-center gap-x-3 gap-y-2 text-[13.5px] leading-snug text-slate-100';
  const textClass = 'flex-1 min-w-[14rem]';
  const tagBase = 'shrink-0 font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded border';
  const tagDown = `${tagBase} bg-rose-500/10 text-rose-400 border-rose-500/20`;
  const tagWarn = `${tagBase} bg-amber-500/10 text-amber-400 border-amber-500/20`;
  const actionClass = 'focus-ring shrink-0 inline-flex items-center min-h-9 px-3 rounded border border-white/20 text-[12.5px] font-medium text-slate-100 hover:bg-white/[0.06] transition-colors';

  let downText = '';
  if (down.length > 0) {
    const first = down[0];
    downText = attention.together && attention.since != null
      ? t(
        `${down.length} mineurs ne répondent plus depuis ${at(attention.since)} : ${list(down)}. Plusieurs en même temps : une coupure de courant, une multiprise ou le Wi-Fi est sans doute en cause.`,
        `${down.length} miners have not responded since ${at(attention.since)}: ${list(down)}. Several at once: a power cut, a power strip or the Wi-Fi is the likely cause.`,
      )
      : down.length === 1
        ? first.since != null
          ? t(`${nameOf(first.id, first.name)} ne répond plus depuis ${at(first.since)}. Vérifie son alimentation, son câble ou son Wi-Fi.`, `${nameOf(first.id, first.name)} has not responded since ${at(first.since)}. Check its power, cable or Wi-Fi.`)
          : t(`${nameOf(first.id, first.name)} ne répond plus. Vérifie son alimentation, son câble ou son Wi-Fi.`, `${nameOf(first.id, first.name)} is not responding. Check its power, cable or Wi-Fi.`)
        : t(
          `${down.length} mineurs ne répondent plus : ${down.map((m) => `${nameOf(m.id, m.name)}${m.since != null ? ` (depuis ${at(m.since)})` : ''}`).join(', ')}.`,
          `${down.length} miners are not responding: ${down.map((m) => `${nameOf(m.id, m.name)}${m.since != null ? ` (since ${at(m.since)})` : ''}`).join(', ')}.`,
        );
  }

  return (
    <section
      role="status"
      aria-live="polite"
      className={`nova-glass border px-5 py-4 ${severe ? 'border-rose-500/35' : 'border-amber-500/35'}`}
    >
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <div className="attention-lines flex-1 min-w-0 space-y-2.5">
          <div className="kicker">{t('À traiter', 'Needs attention')}</div>
          {down.length > 0 && (
            <p className={lineClass}>
              <span className={tagDown}>{t('HORS LIGNE', 'OFFLINE')}</span>
              <span className={textClass}>{downText}</span>
              <button type="button" onClick={onShow} className={actionClass}>
                {down.length > 1
                  ? t(`Voir les ${down.length} mineurs`, `Show the ${down.length} miners`)
                  : t('Voir le mineur', 'Show the miner')}
              </button>
            </p>
          )}
          {hot.length > 0 && (
            <p className={lineClass}>
              <span className={tagDown}>{t('SURCHAUFFE', 'OVERHEATING')}</span>
              <span className={textClass}>
                {t(
                  `${hot.map((m) => `${nameOf(m.id, m.name)} à ${m.temp.toFixed(0)} °C`).join(', ')} : température critique. Vérifie la ventilation, ou baisse son palier.`,
                  `${hot.map((m) => `${nameOf(m.id, m.name)} at ${m.temp.toFixed(0)} °C`).join(', ')}: critical temperature. Check the airflow, or lower its tier.`,
                )}
              </span>
              <Link href={`/overclock?miner=${encodeURIComponent(hot[0].id)}`} className={actionClass}>
                {t('Baisser son palier', 'Lower its tier')}
              </Link>
            </p>
          )}
          {poolDown.length > 0 && (
            <p className={lineClass}>
              <span className={tagWarn}>{t('POOL', 'POOL')}</span>
              <span className={textClass}>
                {t(`${list(poolDown)} : pool injoignable. Panne du pool, DNS ou réseau local.`, `${list(poolDown)}: pool unreachable. Pool outage, DNS or local network.`)}
              </span>
              <Link href="/pools" className={actionClass}>{t('Voir les pools', 'Open pools')}</Link>
            </p>
          )}
          {chips.length > 0 && (
            <p className={lineClass}>
              <span className={tagWarn}>{t('PUCES', 'CHIPS')}</span>
              {/* Liens en inline-block : sur telephone, deux liens insecables
                  colles debordaient de la carte. */}
              <span className={textClass}>
                {t(
                  `${chips.map((m) => `${nameOf(m.id, m.name)} (${m.trouble.label[0]})`).join(', ')} : puces en difficulté. Baisser le réglage d’un cran, ou vérifier l’alimentation et le refroidissement, règle en général le problème. `,
                  `${chips.map((m) => `${nameOf(m.id, m.name)} (${m.trouble.label[1]})`).join(', ')}: chips in trouble. One tuning step down, or checking the power supply and cooling, usually fixes it. `,
                )}
                {/* Un lien par mineur : le reglage pour les erreurs et la chaleur,
                    la fiche pour une puce qui faiblit. Rien ne s'applique sans
                    confirmation sur la page d'arrivee. */}
                {chips.map((m) => (
                  <Link
                    key={m.id}
                    href={m.trouble.kind === 'weak' ? `/miners/${encodeURIComponent(m.id)}` : `/overclock?miner=${encodeURIComponent(m.id)}`}
                    className="focus-ring mr-3 inline-block whitespace-nowrap underline underline-offset-2 text-slate-200 hover:text-white"
                  >
                    {m.trouble.kind === 'weak'
                      ? t(`Voir les puces${chips.length > 1 ? ` de ${nameOf(m.id, m.name)}` : ''}`, `See the chips${chips.length > 1 ? ` of ${nameOf(m.id, m.name)}` : ''}`)
                      : t(`Baisser d’un cran${chips.length > 1 ? ` ${nameOf(m.id, m.name)}` : ''}`, `Step down${chips.length > 1 ? ` ${nameOf(m.id, m.name)}` : ''}`)} →
                  </Link>
                ))}
              </span>
            </p>
          )}
          {redDayIdle && (
            <p className={lineClass}>
              <span className={tagWarn}>{t('TARIF', 'TARIFF')}</span>
              <span className={textClass}>
                {t(
                  'Ton tarif « Tempo — arrêt les jours rouges » suppose que la flotte s’arrête ces jours-là, mais la veille Tempo est désactivée : de novembre à mars, elle minerait au prix rouge (jusqu’à €0.73/kWh).',
                  'Your “Tempo — paused on red days” tariff assumes the fleet stops on those days, but Tempo idle is off: from November to March it would mine at the red price (up to €0.73/kWh).',
                )}
              </span>
              <Link href="/automation" className={actionClass}>{t('Activer la veille Tempo', 'Turn on Tempo idle')}</Link>
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

export default function DashboardPage() {
  // Mises a jour de firmware publiees (pastille sur la ligne du mineur), relues
  // a la fin d'une serie de mises a jour.
  const firmwareSeries = useFirmwareSeries();
  const firmwareStatuses = useFirmwareStatuses(firmwareSeries.series?.finishedAt);
  const updatableCount = useMemo(() => Object.values(firmwareStatuses).filter((status) => status.update !== 'none').length, [firmwareStatuses]);
  const [seriesOpen, setSeriesOpen] = useState(false);
  const router = useRouter();
  const { toast } = useToast();
  const t = useT();
  const { lang } = useLang();
  const [profit, setProfit] = useState<ProfitPayload | null>(() => getPollCache<ProfitPayload>('profitability'));
  const [feed, setFeed] = useState<AlertEvent[]>(() => getPollCache<AlertEvent[]>('alerts-feed') ?? []);
  const [feedLoaded, setFeedLoaded] = useState(() => getPollCache('alerts-feed') !== null);
  // Heure de la derniere lecture du fil : une alerte jamais close mais sans
  // rappel depuis longtemps n'est plus « en cours ».
  const [feedAt, setFeedAt] = useState(0);
  const [scanning, setScanning] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [groupFilter, setGroupFilter] = useState<string>(ALL_GROUPS);
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  // Ajout manuel d'un mineur par IP (fonctionne même quand le scan échoue).
  const [showAdd, setShowAdd] = useState(false);
  const addDialog = useDialog<HTMLDivElement>(showAdd);
  // Carrés de la tuile « En ligne » : quel mineur, dans quel état, au doigt aussi.
  const [unitTipHandlers, unitTipBubble] = useTouchTips();
  // Selection multiple : agir sur plusieurs machines sans repeter le geste.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [addIp, setAddIp] = useState('');
  const [addPort, setAddPort] = useState('');
  const [addBusy, setAddBusy] = useState(false);
  // Periode des graphiques, et mineur mis en avant sur les temperatures.
  const [range, setRange] = useState<HistoryRange>('12h');
  const [historyTab, setHistoryTab] = useState<HistoryTab>('hashrate');
  const [focusId, setFocusId] = useState<string | null>(null);

  const fetchFleet = useCallback(async () => {
    const res = await fetch('/api/miner/fleet');
    if (!res.ok) throw new Error('Fleet fetch failed');
    return await res.json() as FleetData;
  }, []);

  // cacheKey 'fleet' renders the last known data instantly when navigating
  // back to this tab; the poll then refreshes it in the background.
  // 15 s : chaque requete au-dela du cache serveur (4 s) interroge tous les
  // mineurs. Toutes les 5 s, ils l'etaient sans repit pour des chiffres qui
  // bougent a peine ; le bouton Rafraichir et la touche R restent immediats.
  const { data: fleetData, refetch } = useSmartPolling(fetchFleet, { intervalMs: 15_000, cacheKey: 'fleet' });
  const loading = !fleetData;
  const { history, stale: historyStale, refetch: refetchHistory } = useFleetHistory(range, HISTORY_POINTS);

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

  // Cout reel de l'electricite (60s), relu tout de suite apres un changement de tarif.
  const [energy, setEnergy] = useState<EnergyReport | null>(() => getPollCache<EnergyReport>('energy'));
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('/api/miner/energy');
        if (!res.ok) return;
        const json = await res.json() as EnergyReport;
        setPollCache('energy', json);
        if (!cancelled) setEnergy(json);
      } catch { /* ignore */ }
    };
    void load();
    const t = setInterval(load, 60_000);
    const unsubscribe = onConfigChanged(() => void load());
    return () => { cancelled = true; clearInterval(t); unsubscribe(); };
  }, []);

  // Live feed (60s)
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        // Assez d'envois pour regrouper tous les rappels d'une longue panne
        // (4 mineurs × 24 h de rappels horaires = 96 envois).
        const res = await fetch('/api/alerts/history?limit=200');
        if (!res.ok) return;
        const json = await res.json();
        setPollCache('alerts-feed', (json.events || []) as AlertEvent[]);
        if (!cancelled) {
          setFeed((json.events || []) as AlertEvent[]);
          setFeedLoaded(true);
          setFeedAt(Date.now());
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
      // Puce arretee (pause AxeOS 2.15+), carte coupee (NerdQAxe) ou seulement
      // ralentie : le dire. Une carte coupee reprend en redemarrant.
      const how = json.method === 'pause'
        ? t(' : puce arrêtée', ': chip stopped')
        : json.method === 'shutdown'
          ? t(' : carte coupée', ': board powered down')
          : json.method === 'slow' ? t(' : ralenti au minimum, ce firmware ne sait pas s’arrêter', ': slowed to the minimum, this firmware cannot stop') : '';
      toast('success', mode === 'mining'
        ? json.restarted
          ? t(`${miner.name} redémarre pour reprendre (environ 1 min)`, `${miner.name} is restarting to resume (about 1 min)`)
          : t(`${miner.name} reprend`, `${miner.name} resuming`)
        : mode === 'idle'
          ? t(`${miner.name} en veille${how}`, `${miner.name} idle${how}`)
          : t(`${miner.name} arrêté${how}`, `${miner.name} stopped${how}`));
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
  // Quatre « Bitaxe » identiques ne se distinguent pas dans une legende.
  const names = useMemo(() => distinctNames(fleet), [fleet]);
  const nameOf = (id: string, fallback: string) => names.get(id) ?? fallback;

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
        // La route repond 200 meme si des mineurs ont refuse : le message
        // compte ceux qui ont vraiment recu l'ordre, et nomme les autres.
        const json = await res.json().catch(() => null) as {
          successCount?: number;
          results?: Array<{ minerId: string; minerName?: string; success: boolean }>;
        } | null;
        const ok = json?.successCount ?? ids.length;
        const failed = (json?.results ?? []).filter((item) => !item.success).map((item) => item.minerName || item.minerId);
        if (ok === ids.length && !failed.length) {
          toast('success', t(`Redémarrage lancé sur ${ok} mineur(s)`, `Reboot sent to ${ok} miner(s)`));
        } else {
          toast(ok > 0 ? 'warning' : 'error', t(
            `Redémarrage lancé sur ${ok}/${ids.length} mineur(s)${failed.length ? ` · échec : ${failed.join(', ')}` : ''}`,
            `Reboot sent to ${ok}/${ids.length} miner(s)${failed.length ? ` · failed: ${failed.join(', ')}` : ''}`,
          ));
        }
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

  const totals = fleetData?.totals;
  const total = totals?.miners || 0;
  const online = totals?.online || 0;
  const offline = Math.max(0, total - online);
  const powerW = totals?.powerW || 0;
  const hashrateTHs = totals?.hashrateTHs || 0;

  const recommendations = useMemo(() => buildFleetRecommendations(fleet, total, t), [fleet, total, t]);
  const criticalCount = offline + recommendations.filter((r) => r.severity === 'critical').length;
  const warningCount = recommendations.filter((r) => r.severity === 'warning').length;
  const alertsCount = criticalCount + warningCount;

  // Fil d'evenements regroupe. Ce qui est « en cours » se compte comme dans
  // l'en-tete (mineurs muets et conseils graves de maintenant), pas d'apres le
  // journal : une alerte ancienne jamais close n'est pas un probleme actuel.
  const feedList = useMemo(() => feedItems(feed, 5), [feed]);

  // A traiter maintenant : mineurs muets, surchauffe critique, pool perdu.
  const attention = useMemo(() => {
    const mining = (m: FleetMiner) => (m.powerMode ?? 'mining') === 'mining';
    const down = fleet
      .filter((m) => !m.online && mining(m))
      .map((m) => ({ id: m.id, name: m.name, since: m.latest?.ts ?? null }))
      .sort((a, b) => (a.since ?? 0) - (b.since ?? 0));
    // La temperature affichee partout (celle des puces), pas celle du regulateur.
    const hot = fleet
      .filter((m) => m.online && tempLevel(m.latest?.tempAvg ?? 0) === 'crit')
      .map((m) => ({ id: m.id, name: m.name, temp: m.latest?.tempAvg ?? 0 }));
    // AxeOS deduit l'etat du pool de son compteur de parts, remis a zero au
    // demarrage : comme les alertes, on attend 10 minutes de fonctionnement.
    const poolDown = fleet
      .filter((m) => m.online && mining(m) && m.latest?.poolAlive === false
        && (m.protocol !== 'axeos' || (m.uptimeSeconds ?? 0) > 600))
      .map((m) => ({ id: m.id, name: m.name }));
    // Puces : au-dela du seuil d'alerte en erreurs, ou une puce faible ou
    // chaude. Entre les deux seuils, l'etiquette du tableau suffit.
    const chips = fleet.flatMap((m) => {
      const trouble = chipTrouble(m);
      return trouble && (trouble.kind !== 'errors' || trouble.level === 'high') ? [{ id: m.id, name: m.name, trouble }] : [];
    });
    const sinces = down.map((d) => d.since).filter((ts): ts is number => ts != null);
    // Tombes a dix minutes d'intervalle au plus : une cause commune.
    const together = down.length >= 2 && sinces.length === down.length
      && Math.max(...sinces) - Math.min(...sinces) <= 10 * 60_000;
    return { down, hot, poolDown, chips, together, since: sinces.length ? Math.min(...sinces) : null };
  }, [fleet]);
  // Un reglage qui coutera cher : le tarif compte sur un arret que rien ne fera.
  const redDayIdle = Boolean(energy?.tariff.redDayIdleMissing);
  const attentionCount = attention.down.length + attention.hot.length + attention.poolDown.length + attention.chips.length + (redDayIdle ? 1 : 0);

  // Efficacité de la flotte entière, en joules par térahash.
  const fleetEfficiency = hashrateTHs > 0 && powerW > 0 ? powerW / hashrateTHs : null;

  /* ── Lecture de la periode choisie ── */
  const rangeOption = RANGE_OPTIONS.find((option) => option.id === range) ?? RANGE_OPTIONS[2];
  const rangeText = t(rangeOption.fr, rangeOption.en);
  const versusAverage = t(`vs moyenne ${rangeText}`, `vs ${rangeText} average`);
  const hrSeries = useMemo(() => history?.fleet.hashrate ?? [], [history]);
  const powerSeries = useMemo(() => history?.fleet.power ?? [], [history]);
  const efficiencySeries = useMemo(
    () => hrSeries.map((h, i) => {
      const w = powerSeries[i];
      return h && w ? w / h : null;
    }),
    [hrSeries, powerSeries],
  );
  // L'efficacite varie de quelques J/TH : une echelle partant de zero
  // l'aplatirait.
  const efficiencyValues = present(efficiencySeries);
  const efficiencyFloor = efficiencyValues.length ? Math.min(...efficiencyValues) * 0.9 : 0;
  const tempMaxSeries = useMemo(() => history?.fleet.tempMax ?? [], [history]);

  // Reference des ecarts : les seules tranches ou toute la flotte repondait.
  // Une moyenne qui inclut une panne fait lire « +120 % » a un simple retour
  // a la normale.
  const baseline = useMemo(() => {
    if (!history) return null;
    const counts = history.buckets.map((_, i) => history.miners.filter((m) => m.hashrate[i] != null).length);
    const full = Math.max(0, ...counts);
    const normal = counts.map((count) => full > 0 && count === full);
    // Derniere panne terminee : tranches ou il manquait des mineurs (mais pas
    // tous : sans aucune mesure, l'application ne tournait pas).
    let last = -1;
    for (let i = counts.length - 1; i >= 0; i -= 1) if (counts[i] > 0) { last = i; break; }
    let recovery: { from: number; to: number; missing: number } | null = null;
    if (last >= 0 && counts[last] === full) {
      let end = last;
      while (end >= 0 && (counts[end] === full || counts[end] === 0)) end -= 1;
      let start = end;
      while (start > 0 && counts[start - 1] > 0 && counts[start - 1] < full) start -= 1;
      // Deux tranches au moins : un releve manque ne fait pas une panne.
      if (end >= 0 && end - start >= 1) {
        recovery = {
          from: history.buckets[start],
          to: history.buckets[end] + history.bucketMs,
          missing: full - Math.min(...counts.slice(start, end + 1)),
        };
      }
    }
    return {
      excluded: counts.some((count) => count > 0 && count < full),
      enough: normal.filter(Boolean).length >= 3,
      keep: (series: (number | null)[]) => series.map((value, i) => (normal[i] ? value : null)),
      recovery,
    };
  }, [history]);
  const reference = (series: (number | null)[]) => (baseline?.enough ? meanOf(baseline.keep(series)) : null);
  const percentVs = (now: number | null, ref: number | null) =>
    now != null && ref != null && ref > 0 ? ((now - ref) / ref) * 100 : null;
  const hrDelta = percentVs(hashrateTHs > 0 ? hashrateTHs : null, reference(hrSeries));
  const powerDelta = percentVs(powerW > 0 ? powerW : null, reference(powerSeries));
  const efficiencyDelta = percentVs(fleetEfficiency, reference(efficiencySeries));
  const deltaSuffix = baseline?.excluded
    ? t(`vs moyenne ${rangeText} hors pannes`, `vs ${rangeText} average excluding outages`)
    : versusAverage;
  const lastEvent = history?.events[history.events.length - 1];

  const onlineTemps = fleet.filter((m) => m.online && (m.latest?.tempAvg || 0) > 0).map((m) => m.latest?.tempAvg || 0);
  const maxTemp = onlineTemps.length ? Math.max(...onlineTemps) : null;
  const hotCount = onlineTemps.filter((temp) => temp >= TEMP_WARN_C).length;
  // Derniere mesure reussie : son age dit si les chiffres sont encore vrais.
  const measuredAt = Math.max(0, ...fleet.filter((m) => m.online).map((m) => m.latest?.ts || 0));

  // Probabilité de trouver au moins un bloc (processus de Poisson) :
  // λ = hashrate / (difficulté × 2^32) blocs/s, P(T) = 1 − e^(−λT).
  // Une loterie par monnaie : un mineur sur un pool Bitcoin Cash joue contre
  // la difficulte de Bitcoin Cash, environ 280 fois plus basse que Bitcoin.
  const lotteries = useMemo(() => {
    const difficultyOf: Record<Coin, number> = {
      BTC: profit?.crypto?.difficulty || 0,
      BCH: profit?.crypto?.bchDifficulty || 0,
      other: 0,
    };
    const byCoin = new Map<Coin, { ths: number; miners: number }>();
    for (const m of fleet) {
      const ths = m.online ? m.latest?.hashrateTHs || 0 : 0;
      if (ths <= 0) continue;
      const coin = m.coin ?? coinOfPool(m.poolUrl);
      const entry = byCoin.get(coin) ?? { ths: 0, miners: 0 };
      entry.ths += ths;
      entry.miners += 1;
      byCoin.set(coin, entry);
    }
    // Record de chaque monnaie : la meilleure part jamais trouvee par ses
    // mineurs. A la difficulte du reseau, c'etait un bloc.
    const recordOf = new Map<Coin, { diff: number; minerId: string; minerName: string }>();
    for (const m of fleet) {
      const diff = m.latest?.bestShare || 0;
      if (diff <= 0 || !m.poolUrl) continue;
      const coin = m.coin ?? coinOfPool(m.poolUrl);
      const current = recordOf.get(coin);
      if (!current || diff > current.diff) recordOf.set(coin, { diff, minerId: m.id, minerName: m.name });
    }
    return [...byCoin.entries()]
      .map(([coin, { ths, miners }]) => {
        const difficulty = difficultyOf[coin];
        if (!(difficulty > 1)) return { coin, ths, miners, odds: null, record: null };
        const best = recordOf.get(coin);
        const record = best ? { ...best, difficulty, pct: best.diff / difficulty } : null;
        const lambdaPerSec = (ths * 1e12) / (difficulty * 2 ** 32);
        const horizons = [
          { labelFr: '24 heures', labelEn: '24 hours', seconds: 86_400 },
          { labelFr: '30 jours', labelEn: '30 days', seconds: 30 * 86_400 },
          { labelFr: '1 an', labelEn: '1 year', seconds: 365.25 * 86_400 },
          { labelFr: '5 ans', labelEn: '5 years', seconds: 5 * 365.25 * 86_400 },
          { labelFr: '10 ans', labelEn: '10 years', seconds: 10 * 365.25 * 86_400 },
        ].map((h) => ({ ...h, p: 1 - Math.exp(-lambdaPerSec * h.seconds) }));
        return { coin, ths, miners, odds: { horizons, expectedYears: 1 / (lambdaPerSec * 365.25 * 86_400) }, record };
      })
      .sort((a, b) => b.ths - a.ths);
  }, [fleet, profit?.crypto?.difficulty, profit?.crypto?.bchDifficulty]);
  const [lotteryCoin, setLotteryCoin] = useState<Coin | null>(null);
  const lottery = lotteries.find((l) => l.coin === lotteryCoin) ?? lotteries.find((l) => l.odds) ?? null;
  const blockOdds = lottery?.odds ?? null;

  const fmtOdds = (p: number) => {
    if (p >= 0.01) return `${(p * 100).toFixed(1)} %`;
    if (p >= 0.0001) return `${(p * 100).toFixed(3)} %`;
    return `${t('1 sur', '1 in')} ${fmtCompact(Math.round(1 / p))}`;
  };

  // Groupes choisis par l'utilisateur, dans l'ordre alphabetique.
  const groups = useMemo(
    () => [...new Set(fleet.map((m) => m.group).filter((g): g is string => Boolean(g)))].sort((a, b) => a.localeCompare(b)),
    [fleet],
  );
  const hasUngrouped = groups.length > 0 && fleet.some((m) => !m.group);
  // Un groupe qui n'existe plus (renomme, vide) ne doit pas laisser le tableau vide.
  const activeGroup = groupFilter === NO_GROUP
    ? (hasUngrouped ? NO_GROUP : ALL_GROUPS)
    : groups.includes(groupFilter) ? groupFilter : ALL_GROUPS;

  // Lignes du tableau : filtre + recherche, puis tri choisi (ou problèmes d'abord par défaut)
  const visibleFleet = useMemo(() => {
    const temp = (m: FleetMiner) => m.latest?.tempMax ?? m.latest?.tempAvg ?? 0;
    let list = filter === 'online' ? fleet.filter((m) => m.online)
      : filter === 'issues' ? fleet.filter((m) => !m.online || tempLevel(temp(m)) !== 'ok' || chipTrouble(m) !== null)
      : fleet;
    if (activeGroup === NO_GROUP) list = list.filter((m) => !m.group);
    else if (activeGroup) list = list.filter((m) => m.group === activeGroup);
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter((m) =>
        m.name.toLowerCase().includes(q)
        || (m.group || '').toLowerCase().includes(q)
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
    // Par defaut, la gravite d'abord : en panne, puis critique (chaleur ou
    // puces), puis a surveiller, puis le reste ; a gravite egale, la sante.
    const severity = (m: FleetMiner) => {
      if (!m.online) return 0;
      const level = tempLevel(temp(m));
      const chips = chipTrouble(m);
      if (level === 'crit' || chips?.level === 'high') return 1;
      if (level === 'warn' || chips) return 2;
      return 3;
    };
    return [...list].sort((a, b) => severity(a) - severity(b)
      || (a.stats?.healthScore ?? 100) - (b.stats?.healthScore ?? 100)
      || a.name.localeCompare(b.name));
  }, [fleet, filter, activeGroup, search, sortKey, sortDir]);

  // Bilan du groupe choisi : ce qu'il produit et consomme, mineurs en ligne seulement.
  const groupSummary = useMemo(() => {
    if (!activeGroup) return null;
    const members = fleet.filter((m) => (activeGroup === NO_GROUP ? !m.group : m.group === activeGroup));
    const online = members.filter((m) => m.online);
    return {
      count: members.length,
      online: online.length,
      hashrate: online.reduce((sum, m) => sum + (m.latest?.hashrateTHs || 0), 0),
      power: online.reduce((sum, m) => sum + (m.latest?.powerW || 0), 0),
    };
  }, [fleet, activeGroup]);

  // Disponibilite de chaque mineur sur la periode, pour la colonne « Dispo. ».
  const availabilityById = useMemo(
    () => new Map((history ? computeAvailability(history).rows : []).map((row) => [row.id, row])),
    [history],
  );
  const maxMinerHashrate = Math.max(0, ...fleet.filter((m) => m.online).map((m) => m.latest?.hashrateTHs || 0));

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

  /** Case de la rangée « En ligne » : une par mineur, sa couleur dit son état. */
  const unitTone = (m: FleetMiner) => {
    if (!m.online) return { cls: 'bg-rose-500', label: t('hors ligne', 'offline') };
    if (m.powerMode && m.powerMode !== 'mining') return { cls: 'bg-slate-600', label: m.powerMode === 'idle' ? t('en veille', 'idle') : t('arrêté', 'stopped') };
    if (m.shutdown) return { cls: 'bg-rose-500', label: t('arrêté par le mineur', 'stopped by the miner') };
    if (m.miningPaused) return { cls: 'bg-slate-600', label: t('en pause sur le mineur', 'paused on the miner') };
    const level = tempLevel(m.latest?.tempAvg || 0);
    if (level === 'crit') return { cls: 'bg-rose-500', label: t('température critique', 'critical temperature') };
    if (level === 'warn') return { cls: 'bg-amber-500', label: t('température à surveiller', 'temperature to watch') };
    return { cls: 'bg-emerald-500', label: t('en ligne', 'online') };
  };

  const markers: ChartMarker[] = (history?.events ?? []).map((event) => ({
    ts: event.ts,
    label: `${clockLabel(event.ts, lang, isLongRange(range))} · ${eventLabel(event, t)}`,
    title: `${clockLabel(event.ts, lang, isLongRange(range))} · ${eventLabel(event, t)}\n${event.minerIds.map((id, i) => nameOf(id, event.miners[i])).join(', ')}`,
  }));

  return (
    <>
      <Head>
        <title>{`${t('Tableau de bord', 'Dashboard')} · FindMyMiners`}</title>
      </Head>

      {/* Ordre de lecture : ce qui demande une action, les chiffres cles, la
          flotte elle-meme, puis son historique. Le tableau des mineurs vient
          juste apres les chiffres, sur ordinateur comme au telephone. */}
      <div className="flex flex-col gap-6">

      {/* Premier lancement : trois etapes plutot qu'un tableau de zeros. */}
      {!loading && total === 0 && <GettingStarted />}

      {/* A traiter : ce qui demande une action, avant tout chiffre. */}
      {attentionCount > 0 && (
        <AttentionBanner
          attention={attention}
          nameOf={nameOf}
          reference={measuredAt}
          redDayIdle={redDayIdle}
          onShow={() => {
            setFilter('issues');
            setGroupFilter(ALL_GROUPS);
            setSearch('');
            document.getElementById('mes-mineurs')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
        />
      )}

      {/* Rangée KPI : le chiffre qui compte en grand, quatre repères autour,
          chacun comparé à sa moyenne sur la période. */}
      {/* La place disponible, pas la largeur de l'ecran, decide de la grille :
          sans barre laterale, les cinq reperes tiennent sur une ligne. */}
      {/* Deux colonnes des le telephone : empiles, les quatre reperes
          occupaient a eux seuls un ecran et demi. */}
      <div className="@container">
      <section className="grid grid-cols-2 @4xl:grid-cols-4 @6xl:grid-cols-[1.4fr_repeat(4,minmax(0,1fr))] gap-3 @md:gap-4 stagger" aria-label={t('Indicateurs clés', 'Key figures')}>

        <div className="kpi-card kpi-hero nova-glass p-5 flex flex-col col-span-2 @4xl:col-span-4 @6xl:col-span-1">
          <div className="kicker">
            {t('Hashrate de la flotte', 'Fleet hashrate')}
            <Hint>{t('La puissance de calcul de toute la flotte : combien d’essais par seconde pour trouver un bloc. 1 TH/s = mille milliards d’essais par seconde.', 'The computing power of your whole fleet: how many guesses per second at finding a block. 1 TH/s = a trillion guesses per second.')}</Hint>
          </div>
          <div className="num-hero mt-4 flex items-baseline gap-1.5">
            {loading ? '—' : <AnimatedNumber value={hashrateTHs} format={(n) => n.toFixed(2)} />}
            <span className="num-hero-unit">TH/s</span>
          </div>
          <Delta value={hrDelta} upIsGood suffix={deltaSuffix} />
          {/* Une panne terminee dans la periode : quand la flotte est revenue. */}
          {baseline?.recovery && (
            <div className="mt-1 text-[12px] text-slate-400">
              {t(
                `Revenu à la normale à ${clockLabel(baseline.recovery.to, lang, isLongRange(range))} après ${spanLabel(baseline.recovery.to - baseline.recovery.from, t)} de panne (${baseline.recovery.missing} mineur${baseline.recovery.missing > 1 ? 's' : ''})`,
                `Back to normal at ${clockLabel(baseline.recovery.to, lang, isLongRange(range))} after a ${spanLabel(baseline.recovery.to - baseline.recovery.from, t)} outage (${baseline.recovery.missing} miner${baseline.recovery.missing > 1 ? 's' : ''})`,
              )}
            </div>
          )}
          {lastEvent && (
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-slate-500">
              <span>{clockLabel(lastEvent.ts, lang, isLongRange(range))} · {eventLabel(lastEvent, t)}</span>
              {/* Un reglage d'overclock se defait d'ici, sans retrouver les valeurs d'avant. */}
              {lastEvent.revert && (lastEvent.revert.done
                ? <span className="text-slate-600">· {t('annulé', 'undone')}</span>
                : <UndoTuningButton batch={lastEvent.revert.batch} onDone={() => void refetchHistory()} />)}
            </div>
          )}
        </div>

        <div className="kpi-card nova-glass p-4 @md:p-5 flex flex-col min-w-0">
          <div className="kicker">{t('En ligne', 'Online')}</div>
          <div className="num-hero mt-4 flex items-baseline gap-1.5">
            {loading ? '—' : online}
            <span className="num-hero-unit">/ {total}</span>
          </div>
          <div className="mt-3 flex flex-wrap gap-1" {...unitTipHandlers}>
            {fleet.map((m) => {
              const tone = unitTone(m);
              return (
                <span
                  key={m.id}
                  title={`${nameOf(m.id, m.name)} · ${tone.label}`}
                  className={`relative w-3.5 h-3.5 rounded-[3px] pointer-coarse:before:absolute pointer-coarse:before:-inset-0.5 data-tip:outline data-tip:outline-2 data-tip:outline-slate-100 ${tone.cls}`}
                />
              );
            })}
            {unitTipBubble}
          </div>
          <Link href="/alerts" className="focus-ring mt-auto pt-3 inline-flex items-center gap-1 text-[12px] text-slate-400 hover:text-slate-200">
            {/* Avant la première mesure, on ne sait rien : pas d'« Aucune alerte ». */}
            {!fleetData
              ? t('Voir les alertes', 'See alerts')
              : alertsCount === 0
              ? t('Aucune alerte', 'No alerts')
              : (
                <>
                  <span className={criticalCount > 0 ? 'text-rose-400 font-semibold' : 'text-amber-400 font-semibold'}>{alertsCount}</span>
                  {t(` alerte${alertsCount > 1 ? 's' : ''} · ${criticalCount} critique${criticalCount > 1 ? 's' : ''}`, ` alert${alertsCount > 1 ? 's' : ''} · ${criticalCount} critical`)}
                </>
              )}
            <span aria-hidden="true"> →</span>
          </Link>
        </div>

        <div className="kpi-card nova-glass p-4 @md:p-5 flex flex-col min-w-0">
          <div className="kicker">{t('Consommation', 'Power')}</div>
          <div className="num-hero mt-4 flex items-baseline gap-1.5">
            {loading ? '—' : <AnimatedNumber value={powerW} format={(n) => n.toFixed(0)} />}
            <span className="num-hero-unit">W</span>
          </div>
          <div className="mt-3"><Sparkline values={powerSeries} width={140} height={28} /></div>
          <Delta value={powerDelta} upIsGood={false} suffix={deltaSuffix} />
          {/* Ce que l'electricite a reellement coute, au prix de chaque heure. */}
          {energy && energy.month.kwh > 0 && (
            <div className="mt-1.5 text-[12px] text-slate-400" title={lang === 'fr' ? energy.tariff.offer : energy.tariff.offerEn}>
              <span className="font-mono text-slate-200">{fmtEur(energy.today.eur)}</span> {t('aujourd’hui', 'today')}
              {' · '}
              <span className="font-mono text-slate-200">{fmtEur(energy.month.eur)}</span> {t('ce mois', 'this month')}
            </div>
          )}
        </div>

        <div className="kpi-card nova-glass p-4 @md:p-5 flex flex-col min-w-0">
          <div className="kicker">
            {t('Efficacité', 'Efficiency')}
            <Hint>{t('Joules par terahash : l’électricité dépensée pour chaque TH calculé. Plus c’est bas, mieux c’est — sous 20 J/TH, c’est excellent.', 'Joules per terahash: the electricity spent for each TH computed. Lower is better — under 20 J/TH is excellent.')}</Hint>
          </div>
          <div className="num-hero mt-4 flex items-baseline gap-1.5">
            {fleetEfficiency !== null ? fleetEfficiency.toFixed(1) : '—'}
            <span className="num-hero-unit">J/TH</span>
          </div>
          <div className="mt-3">
            <Sparkline values={efficiencySeries} width={140} height={28} min={efficiencyFloor} />
          </div>
          <Delta value={efficiencyDelta} upIsGood={false} suffix={deltaSuffix} />
        </div>

        <div className="kpi-card nova-glass p-4 @md:p-5 flex flex-col min-w-0">
          <div className="kicker">{t('Température max', 'Max temperature')}</div>
          <div className="num-hero mt-4 flex items-baseline gap-1.5">
            {maxTemp !== null ? maxTemp.toFixed(0) : '—'}
            <span className="num-hero-unit">°C</span>
          </div>
          <div className="mt-3">
            <Sparkline values={tempMaxSeries} width={140} height={28} min={30} max={Math.max(TEMP_CRIT_C + 5, ...present(tempMaxSeries))} />
          </div>
          <div className="mt-2 text-[12px] text-slate-400">
            {maxTemp === null ? '—' : hotCount === 0
              ? t(`Toute la flotte sous ${TEMP_WARN_C} °C`, `Whole fleet under ${TEMP_WARN_C} °C`)
              : <span className="text-amber-400">{t(`${hotCount} mineur${hotCount > 1 ? 's' : ''} à ${TEMP_WARN_C} °C ou plus`, `${hotCount} miner${hotCount > 1 ? 's' : ''} at ${TEMP_WARN_C} °C or more`)}</span>}
          </div>
        </div>

      </section>
      </div>

      {/* Mempool : la flotte dessinée en blocs, comme un explorateur. */}
      {theme === 'mempool' && fleet.length > 0 && <FleetBlocks miners={fleet} />}

      {/* Mes mineurs */}
      <div id="mes-mineurs" className="nova-glass flex flex-col overflow-hidden relative min-h-[260px] scroll-mt-20">

          {/* Table Toolbar */}
          {/* Titre et outils passent a la ligne quand la place manque, au lieu
              de se chevaucher. */}
          <div className="min-h-[76px] flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 sm:px-6 py-4 border-b border-white/[0.07] bg-white/[0.01] shrink-0">
            <div className="flex items-center gap-3 shrink-0">
              <div>
                <div className="kicker">{t('Flotte', 'Fleet')}</div>
                <h2 className="panel-title">{t('Mes mineurs', 'My miners')}</h2>
                {/* Age de la mesure et automatismes actifs : ce qui dit si ces
                    chiffres sont frais, et ce qui les regle en ce moment. */}
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <Freshness measuredAt={measuredAt} />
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
              </div>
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
              {/* Groupes : seulement quand l'utilisateur en a cree (fiche mineur). */}
              {groups.length > 0 && (
                <select
                  value={activeGroup}
                  onChange={(e) => setGroupFilter(e.target.value)}
                  aria-label={t('Filtrer par groupe', 'Filter by group')}
                  className="focus-ring bg-obsidian-950 border border-white/10 rounded-md py-1 pl-2 pr-6 text-xs text-slate-200 max-w-[11rem]"
                >
                  <option value={ALL_GROUPS}>{t('Tous les groupes', 'All groups')}</option>
                  {groups.map((g) => <option key={g} value={g}>{g}</option>)}
                  {hasUngrouped && <option value={NO_GROUP}>{t('Sans groupe', 'No group')}</option>}
                </select>
              )}
              {/* Les cartes (sous 1280 px) n'ont pas d'en-têtes cliquables :
                  le tri passe par ce menu. */}
              <select
                value={sortKey ? `${sortKey}:${sortDir}` : ''}
                onChange={(e) => {
                  const [key, dir] = e.target.value.split(':');
                  setSortKey((key || null) as SortKey | null);
                  setSortDir(dir === 'asc' ? 'asc' : 'desc');
                }}
                aria-label={t('Trier les mineurs', 'Sort miners')}
                className="xl:hidden focus-ring bg-obsidian-950 border border-white/10 rounded-md py-1 pl-2 pr-6 text-xs text-slate-200 max-w-[11rem]"
              >
                <option value="">{t('Problèmes d’abord', 'Issues first')}</option>
                <option value="hashrate:desc">{t('Hashrate le plus haut', 'Highest hashrate')}</option>
                <option value="temp:desc">{t('Le plus chaud', 'Hottest')}</option>
                <option value="power:desc">{t('Le plus gourmand', 'Highest power')}</option>
                <option value="efficiency:asc">{t('Le plus efficace', 'Most efficient')}</option>
                <option value="name:asc">{t('Nom (A → Z)', 'Name (A → Z)')}</option>
              </select>
              <div className="hidden sm:block w-px h-5 bg-white/10 mx-0.5" />
              <FirmwareSeriesButton state={firmwareSeries} available={updatableCount} onOpen={() => setSeriesOpen(true)} />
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


          {/* Bilan du groupe filtre : ce qu'il produit, sans additionner a la main. */}
          {groupSummary && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 sm:px-6 py-2.5 border-b border-white/[0.07] text-xs text-slate-400">
              <span className="font-medium text-slate-200">{activeGroup === NO_GROUP ? t('Sans groupe', 'No group') : activeGroup}</span>
              <span>
                {t(`${groupSummary.count} mineur${groupSummary.count > 1 ? 's' : ''}`, `${groupSummary.count} miner${groupSummary.count > 1 ? 's' : ''}`)}
                {groupSummary.online < groupSummary.count && (
                  <span className="text-rose-400"> · {t(`${groupSummary.count - groupSummary.online} hors ligne`, `${groupSummary.count - groupSummary.online} offline`)}</span>
                )}
              </span>
              <span className="font-mono">{thsLabel(groupSummary.hashrate)} TH/s</span>
              <span className="font-mono">{Math.round(groupSummary.power)} W</span>
              <button
                type="button"
                onClick={() => setGroupFilter(ALL_GROUPS)}
                className="focus-ring ml-auto text-[11px] text-slate-500 hover:text-slate-200 transition-colors"
              >
                {t('Voir toute la flotte', 'Show the whole fleet')}
              </button>
            </div>
          )}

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

          {/* Liste en cartes, sous 1280 px : les huit colonnes en « nowrap »
              font 1 080 px ; plus etroit (telephone, tablette, petit portable),
              la colonne Actions sortait du cadre. Memes donnees, empilees. */}
          <div className="xl:hidden divide-y divide-white/[0.06]">
            {visibleFleet.map((miner) => {
              const temp = miner.latest?.tempAvg || 0;
              const hr = miner.latest?.hashrateTHs || 0;
              const power = miner.latest?.powerW || 0;
              const efficiency = hr > 0 && power > 0 ? power / hr : null;
              const diff = miner.latest?.bestShare || 0;
              const status = minerStatus(miner, t);
              const shares = shareStats(miner.latest, miner.chips?.rejectReasons);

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
                    <div role="img" aria-label={status.label} title={status.label} className={`w-1.5 h-1.5 rounded-full shrink-0 ${status.dot}`} />
                    <span className="font-sans font-medium text-slate-200 truncate">{nameOf(miner.id, miner.name)}</span>
                    {miner.group && !activeGroup && <span className="text-[11px] text-slate-500 truncate">{miner.group}</span>}
                    {!miner.online && (
                      <span className="bg-rose-500/10 text-rose-500 text-[11px] px-1 rounded border border-rose-500/20 shrink-0">{t('HORS LIGNE', 'OFFLINE')}</span>
                    )}
                    <ChipBadge miner={miner} />
                    <FirmwareBadge status={firmwareStatuses[miner.id]} compact href={`/miners/${encodeURIComponent(miner.id)}?firmware=1`} />
                    <span className="ml-auto font-mono text-sm text-slate-100 shrink-0">{miner.online ? `${thsLabel(hr)} TH/s` : '—'}</span>
                  </div>

                  <div className="mt-2.5 flex items-center gap-4 font-mono text-[11px] text-slate-500 flex-wrap">
                    {miner.online ? <TempValue celsius={temp} /> : <span>—</span>}
                    <span>{power > 0 ? `${power.toFixed(0)} W` : '—'}</span>
                    {efficiency !== null && <span>{efficiency.toFixed(1)} J/TH</span>}
                    {diff > 0 && <span className="text-gold-400 font-semibold">{formatDiff(diff)}</span>}
                    {miner.online && shares.refused > 0 && (
                      <span className={REJECT_TONE_CLASS[rejectTone(shares.pct)]}>
                        {t(`${shares.refused} rejet${shares.refused > 1 ? 's' : ''}`, `${shares.refused} reject${shares.refused > 1 ? 's' : ''}`)} · {rejectPctLabel(shares, t)}
                      </span>
                    )}
                    {modelLabelOf(miner) && <span className="font-sans truncate">{modelLabelOf(miner)}</span>}
                    <span className="inline-flex items-center gap-1 min-w-0">
                      {miner.poolUrl && <CoinLogo coin={miner.coin ?? coinOfPool(miner.poolUrl)} ticker={miner.coinTicker} size={13} />}
                      <span className="truncate">{miner.poolUrl ? poolLabel(miner.poolUrl) : '—'}</span>
                    </span>
                  </div>

                  <div className="mt-3 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                    <PowerButton miner={miner} onChange={handlePower} />
                    <RebootButton miner={miner} onReboot={handleReboot} />
                    <DeleteButton miner={miner} onRemove={handleRemove} />
                    <span className="ml-auto font-mono text-[11px]">
                      <AvailabilityBar row={availabilityById.get(miner.id)} name={nameOf(miner.id, miner.name)} rangeText={rangeText} />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Table Container (Scrollable) */}
          <div className="hidden xl:block flex-1 min-h-0 overflow-auto relative">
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
                  <th className="py-3.5 px-3 w-10 font-semibold"><span className="sr-only">{t('État', 'Status')}</span></th>
                  {([
                    ['name', 'Mineur', 'Miner', ''],
                    ['hashrate', 'Hashrate', 'Hashrate', ''],
                    [null, `Dispo. ${rangeOption.fr}`, `Avail. ${rangeOption.en}`, '', [
                      `Part de la période (${rangeOption.fr}) passée à miner. En rouge, les moments où le mineur ne répondait plus ; en gris, la veille.`,
                      `Share of the period (${rangeOption.en}) spent mining. Red: the miner was not responding; grey: idle.`,
                    ]],
                    ['temp', 'Temp', 'Temp', 'text-right'],
                    ['efficiency', 'Conso · Effic.', 'Power · Effic.', 'text-right'],
                    [null, 'Rejets', 'Rejects', 'text-right', [
                      'Partages refusés par le pool depuis le démarrage du mineur : rejetés, et périmés (stale, arrivés après un changement de travail). Quelques-uns sont normaux ; à partir de 2 % c’est à surveiller, de 5 % quelque chose cloche (pool, réseau ou réglage).',
                      'Shares the pool refused since the miner started: rejected, and stale (sent after the pool moved to new work). A few are normal; from 2% keep an eye on it, from 5% something is wrong (pool, network or tuning).',
                    ]],
                    [null, 'Meilleur diff', 'Best diff', 'text-right', [
                      'Le share le plus difficile jamais trouvé par ce mineur. Si un jour il dépasse la difficulté du réseau, c’est un bloc.',
                      'The hardest share this miner has ever found. If it ever beats the network difficulty, that’s a block.',
                    ]],
                  ] as [SortKey | null, string, string, string, [string, string]?][]).map(([key, fr, en, align, hint]) => (
                    <th key={en} className={`py-3.5 px-3 font-semibold ${align}`}>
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
                      {hint && <Hint>{t(hint[0], hint[1])}</Hint>}
                    </th>
                  ))}
                  <th className="py-3.5 px-3 font-semibold text-center w-10"><span className="sr-only">{t('Actions', 'Actions')}</span></th>
                </tr>
              </thead>

              {loading ? (
                <tbody className="divide-y divide-white/[0.03]">
                  {[0, 1, 2, 3].map((i) => (
                    <tr key={i} className="nova-shimmer">
                      <td className="py-4 px-4" colSpan={10}>
                        <div className={`h-4 bg-white/5 rounded ${i === 1 ? 'w-11/12' : i === 3 ? 'w-10/12' : 'w-full'}`} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              ) : total === 0 ? (
                <tbody>
                  <tr>
                    <td colSpan={10} className="py-24 text-center">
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
                      <td colSpan={10} className="py-12 text-center text-slate-500 font-sans text-xs">
                        {t('Aucun mineur ne correspond à ce filtre.', 'No miner matches this filter.')}
                      </td>
                    </tr>
                  )}
                  {visibleFleet.map((miner) => {
                    const temp = miner.latest?.tempAvg || 0;
                    const hr = miner.latest?.hashrateTHs || 0;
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
                    const warn = miner.online && (tempLevel(temp) !== 'ok' || (health > 0 && health < 60));
                    const hrTone = !miner.online ? 'text-slate-500' : warn ? 'text-amber-400' : 'text-slate-200';
                    // Barre : part du plus gros mineur, pour comparer d'un coup d'oeil.
                    const share = miner.online && maxMinerHashrate > 0 ? Math.max(2, Math.round((hr / maxMinerHashrate) * 100)) : 0;
                    const modelLabel = modelLabelOf(miner);
                    const status = minerStatus(miner, t);
                    const shares = shareStats(miner.latest, miner.chips?.rejectReasons);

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
                        <td className="py-3.5 px-3">
                          {/* La sante tient dans la couleur de la pastille, qui
                              se lit sans bouger les yeux (voir minerStatus). */}
                          <div role="img" aria-label={status.label} title={status.label} className={`w-1.5 h-1.5 rounded-full ${status.dot}`} />
                        </td>
                        <td className={`py-3 px-3 ${!miner.online ? 'text-slate-500' : ''}`}>
                          <div className={`font-medium font-sans flex items-center gap-2 ${miner.online ? 'text-slate-200' : ''}`}>
                            {nameOf(miner.id, miner.name)}
                            {!miner.online && (
                              <span className="bg-rose-500/10 text-rose-500 text-[11px] px-1 rounded border border-rose-500/20">{t('HORS LIGNE', 'OFFLINE')}</span>
                            )}
                            <ChipBadge miner={miner} />
                            <FirmwareBadge status={firmwareStatuses[miner.id]} compact href={`/miners/${encodeURIComponent(miner.id)}?firmware=1`} />
                          </div>
                          {/* Groupe, modele (s'il differe du nom) et pool, sur une ligne. */}
                          <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                            {miner.group && !activeGroup && <span className="text-slate-400">{miner.group}</span>}
                            {miner.group && !activeGroup && <span aria-hidden="true">·</span>}
                            {modelLabel && <span>{modelLabel}</span>}
                            {modelLabel && <span aria-hidden="true">·</span>}
                            {poolAlive ? (
                              <span className="inline-flex items-center gap-1">
                                {/* Le vrai logo de la monnaie minée : Bitcoin ou Bitcoin Cash. */}
                                {miner.poolUrl && <CoinLogo coin={miner.coin ?? coinOfPool(miner.poolUrl)} ticker={miner.coinTicker} size={13} />}
                                {miner.poolUrl ? poolLabel(miner.poolUrl) : '—'}
                              </span>
                            ) : !miner.online ? (
                              // Hors ligne : c'est le mineur qui ne repond plus, pas
                              // son pool. On date sa derniere mesure.
                              <span>
                                {miner.latest?.ts
                                  ? t(`dernière mesure ${clockLabel(miner.latest.ts, lang, new Date(miner.latest.ts).toDateString() !== new Date(measuredAt || miner.latest.ts).toDateString())}`, `last reading ${clockLabel(miner.latest.ts, lang, new Date(miner.latest.ts).toDateString() !== new Date(measuredAt || miner.latest.ts).toDateString())}`)
                                  : t('jamais mesuré', 'never measured')}
                              </span>
                            ) : (
                              <span className="text-rose-400">{t('pool injoignable', 'pool unreachable')}</span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <div className={`flex items-center gap-2 ${hrTone}`}>
                            <div className="w-14 h-2.5 flex items-center" aria-hidden="true">
                              {miner.online && <div className="h-2.5 rounded-r" style={{ width: `${share}%`, background: 'var(--info)' }} />}
                            </div>
                            {/* Une seule unite, chiffres alignes a droite : les
                                ecarts se comparent sans conversion. */}
                            {miner.online ? (
                              <span>
                                <span className="inline-block min-w-[2.75rem] text-right">{thsLabel(hr)}</span>
                                <span className="text-slate-600"> TH/s</span>
                              </span>
                            ) : <span>—</span>}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <AvailabilityBar row={availabilityById.get(miner.id)} name={nameOf(miner.id, miner.name)} rangeText={rangeText} />
                        </td>
                        <td className="py-3 px-3 text-right">
                          {miner.online ? <TempValue celsius={temp} /> : <span className="text-slate-500">—</span>}
                          {miner.online && typeof miner.noisedB === 'number' && miner.noisedB > 0 && (
                            <div className="text-[11px] text-slate-500" title={t('Niveau sonore mesuré par le mineur', 'Noise level measured by the miner')}>{Math.round(miner.noisedB)} dB</div>
                          )}
                        </td>
                        {/* Conso et efficacite disent la meme chose sous deux
                            angles : elles tiennent dans une colonne. */}
                        <td className="py-3 px-3 text-right" title={efficiency !== null ? t(`${efficiency.toFixed(1)} joules par terahash — plus bas est meilleur`, `${efficiency.toFixed(1)} joules per terahash — lower is better`) : undefined}>
                          <span className={!miner.online ? 'text-slate-500' : 'text-slate-400'}>
                            {power > 0 ? <>{power.toFixed(0)}<span className="text-slate-600"> W</span></> : '—'}
                          </span>
                          {efficiency !== null && (
                            <>
                              <span className="text-slate-700"> · </span>
                              <span className={!miner.online ? 'text-slate-500' : effTone}>{efficiency.toFixed(1)}<span className="text-slate-600"> J/TH</span></span>
                            </>
                          )}
                          {/* Ce que ce mineur coute en electricite, par jour. */}
                          {miner.online && (miner.profitability?.dailyElecCostEur ?? 0) > 0 && (
                            <div className="text-[11px] text-slate-500" title={t('Coût d’électricité de ce mineur par jour, au tarif en cours', 'This miner’s electricity cost per day, at the current tariff')}>
                              {fmtEur(miner.profitability?.dailyElecCostEur)}{t(' / jour', ' / day')}
                            </div>
                          )}
                        </td>
                        {/* Refus du pool depuis le demarrage : le nombre, puis la part. */}
                        <td
                          className="py-3 px-3 text-right"
                          title={shares.pct !== null
                            ? t(`${shares.rejected} rejeté${shares.rejected > 1 ? 's' : ''} · ${shares.stale} périmé${shares.stale > 1 ? 's' : ''} (stale) sur ${shares.accepted + shares.refused} partages, depuis le démarrage`, `${shares.rejected} rejected · ${shares.stale} stale out of ${shares.accepted + shares.refused} shares, since start`)
                            : undefined}
                        >
                          {miner.online && shares.pct !== null ? (
                            <span className={REJECT_TONE_CLASS[rejectTone(shares.pct)]}>
                              {shares.refused}<span className="text-slate-600"> · </span>{rejectPctLabel(shares, t)}
                            </span>
                          ) : <span className="text-slate-500">—</span>}
                        </td>
                        <td className={`py-3 px-3 text-right font-semibold ${diff > 0 ? 'text-gold-400' : 'text-slate-500'}`}>{diff > 0 ? formatDiff(diff) : '—'}</td>
                        <td className="py-3 px-3 text-center">
                          <div className="flex items-center justify-center gap-1">
                            <PowerButton miner={miner} onChange={handlePower} />
                            <RebootButton miner={miner} onReboot={handleReboot} />
                            <DeleteButton miner={miner} onRemove={handleRemove} />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              )}
            </table>
          </div>
        </div>

      {/* Historique : un seul bloc, un onglet par courbe, la periode dans son
          en-tete. La disponibilite de chaque mineur est deja dans le tableau. */}
      <section className="nova-glass p-5" aria-label={t('Historique de la flotte', 'Fleet history')}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 mb-4">
          <div>
            <div className="kicker">{t('Historique', 'History')} · {rangeText}</div>
            <h2 className="panel-title">{t('La flotte dans le temps', 'The fleet over time')}</h2>
          </div>
          <div className="flex items-center rounded border border-white/10 overflow-hidden" role="tablist" aria-label={t('Courbe affichée', 'Chart shown')}>
            {HISTORY_TABS.map((tab) => (
              <button
                key={tab.id}
                id={`historique-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={historyTab === tab.id}
                aria-controls="historique-courbe"
                onClick={() => setHistoryTab(tab.id)}
                className={`focus-ring px-3 py-1.5 text-[12px] transition-colors ${
                  historyTab === tab.id
                    ? 'bg-btc-500/15 text-btc-400 font-semibold'
                    : 'text-slate-500 hover:text-slate-200 hover:bg-white/[0.03]'
                }`}
              >
                {t(tab.fr, tab.en)}
              </button>
            ))}
          </div>
          <div className="ml-auto flex items-center gap-2">
            <span className="kicker-sm">{t('Période', 'Period')}</span>
            <div className="flex items-center rounded border border-white/10 overflow-hidden" role="group" aria-label={t('Période des graphiques', 'Chart period')}>
              {RANGE_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setRange(option.id)}
                  aria-pressed={range === option.id}
                  className={`focus-ring px-3 py-1.5 text-[12px] font-mono transition-colors ${
                    range === option.id
                      ? 'bg-btc-500/15 text-btc-400 font-semibold'
                      : 'text-slate-500 hover:text-slate-200 hover:bg-white/[0.03]'
                  }`}
                >
                  {t(option.fr, option.en)}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div id="historique-courbe" role="tabpanel" aria-labelledby={`historique-${historyTab}`}>
          {historyTab === 'hashrate' && (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-3">
                  <span className="text-[12px] text-slate-500 pb-0.5">
                    {t('TH/s · somme des mineurs', 'TH/s · sum of all miners')}
                    <span className="[@media(hover:none)]:hidden">{t(' · survolez pour la valeur de chaque tranche', ' · hover for each slice')}</span>
                    <span className="hidden [@media(hover:none)]:inline">{t(' · touchez une tranche pour sa valeur', ' · tap a slice for its value')}</span>
                  </span>
                  <span className="ml-auto inline-flex items-center gap-1.5 text-[12px] text-slate-400 pb-0.5">
                    <span className="w-3 h-3 rounded-sm bg-white/[0.06] border border-white/10" aria-hidden="true" />
                    {t('Pas de mesure', 'No data')}
                  </span>
              </div>
              <HistoryFrame history={history} stale={historyStale} height={240} emptyText={t('Pas encore d’historique.', 'No history yet.')}>
                {(h) => {
                  if (!present(h.fleet.hashrate).length) return null;
                  const scale = niceScale(Math.max(...present(h.fleet.hashrate)));
                  const last = [...h.fleet.hashrate].reverse().find((v) => v != null);
                  return (
                    <TimeChart
                      buckets={h.buckets}
                      bucketMs={h.bucketMs}
                      series={[{ id: 'fleet', values: h.fleet.hashrate, emphasis: true }]}
                      area
                      yMax={scale.top}
                      yTicks={scale.ticks}
                      markers={markers}
                      height={240}
                      endLabel={last != null ? `${last.toFixed(1)} TH/s` : undefined}
                      columnTitle={(i) => {
                        const hr = h.fleet.hashrate[i];
                        const w = h.fleet.power[i];
                        return `${bucketLabel(h, i, lang)}\n${hr == null ? t('Pas de mesure', 'No data') : `${hr.toFixed(2)} TH/s${w != null ? ` · ${Math.round(w)} W` : ''}`}`;
                      }}
                      gapLabel={t('Pas de mesure', 'No data')}
                      ariaLabel={t(`Hashrate de la flotte sur ${rangeText}`, `Fleet hashrate over ${rangeText}`)}
                      lang={lang}
                    />
                  );
                }}
              </HistoryFrame>
            </>
          )}
          {historyTab === 'temp' && (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-3">
                <span className="text-[12px] text-slate-500">{t('°C · une courbe par mineur, une seule en couleur', '°C · one curve per miner, one in colour')}</span>
                <Link href="/temperatures" className="focus-ring ml-auto pb-0.5 text-[11px] uppercase font-semibold text-btc-500 hover:text-white transition-colors">
                  {t('Matrice thermique', 'Heat matrix')} →
                </Link>
              </div>
            <HistoryFrame history={history} stale={historyStale} height={230} emptyText={t('Pas encore de mesure de température.', 'No temperature reading yet.')}>
              {(h) => {
                const withTemps = h.miners.filter((m) => present(m.temp).length > 0);
                if (!withTemps.length) return null;
                const peakOf = (temps: (number | null)[]) => Math.max(...present(temps));
                const hottest = withTemps.reduce((a, b) => (peakOf(b.temp) > peakOf(a.temp) ? b : a));
                const focus = withTemps.find((m) => m.id === focusId) ?? hottest;
                const all = withTemps.flatMap((m) => present(m.temp));
                const yMin = Math.min(30, Math.floor((Math.min(...all) - 5) / 10) * 10);
                const yMax = Math.max(TEMP_CRIT_C + 10, Math.ceil((Math.max(...all) + 5) / 10) * 10);
                const ticks = Array.from({ length: (yMax - yMin) / 10 + 1 }, (_, i) => yMin + i * 10);
                const lastTemp = [...focus.temp].reverse().find((v) => v != null);
                return (
                  <>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 mb-2 text-[12px] text-slate-400">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-4 h-0.5 rounded-full" style={{ background: 'var(--info)' }} aria-hidden="true" />
                        {nameOf(focus.id, focus.name)} · {t('pic', 'peak')} {peakOf(focus.temp).toFixed(0)} °C
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-4 h-0.5 rounded-full bg-slate-600" aria-hidden="true" />
                        {t('autres mineurs', 'other miners')}
                      </span>
                    </div>
                    <TimeChart
                      buckets={h.buckets}
                      bucketMs={h.bucketMs}
                      series={withTemps.map((m) => ({ id: m.id, values: m.temp, emphasis: m.id === focus.id }))}
                      yMin={yMin}
                      yMax={yMax}
                      yTicks={ticks}
                      thresholds={[
                        { value: TEMP_WARN_C, label: t(`${TEMP_WARN_C} °C · attention`, `${TEMP_WARN_C} °C · watch`), tone: 'warning' },
                        { value: TEMP_CRIT_C, label: t(`${TEMP_CRIT_C} °C · critique`, `${TEMP_CRIT_C} °C · critical`), tone: 'danger' },
                      ]}
                      markers={markers}
                      height={230}
                      endLabel={lastTemp != null ? `${lastTemp.toFixed(0)} °C` : undefined}
                      columnTitle={(i) => {
                        const rows = withTemps
                          .filter((m) => m.temp[i] != null)
                          .sort((a, b) => (b.temp[i] as number) - (a.temp[i] as number))
                          .map((m) => `${nameOf(m.id, m.name)} : ${(m.temp[i] as number).toFixed(0)} °C`);
                        return `${bucketLabel(h, i, lang)}\n${rows.length ? rows.join('\n') : t('Pas de mesure', 'No data')}`;
                      }}
                      gapLabel={t('Pas de mesure', 'No data')}
                      ariaLabel={t(`Température des puces sur ${rangeText}, ${nameOf(focus.id, focus.name)} mis en avant`, `Chip temperature over ${rangeText}, ${nameOf(focus.id, focus.name)} highlighted`)}
                      lang={lang}
                    />
                    <div className="flex flex-wrap gap-1.5 mt-3" role="group" aria-label={t('Mineur mis en avant', 'Highlighted miner')}>
                      {withTemps.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setFocusId(m.id)}
                          aria-pressed={m.id === focus.id}
                          className={`focus-ring px-2.5 py-1 rounded-full border text-[12px] transition-colors ${
                            m.id === focus.id
                              ? 'border-blue-400/60 bg-blue-500/10 text-slate-100'
                              : 'border-white/10 text-slate-400 hover:text-slate-200 hover:border-white/20'
                          }`}
                        >
                          {nameOf(m.id, m.name)}
                        </button>
                      ))}
                    </div>
                  </>
                );
              }}
            </HistoryFrame>
            </>
          )}
          {historyTab === 'energy' && (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-3">
                <span className="text-[12px] text-slate-500">{t('W · consommation de toute la flotte', 'W · power draw of the whole fleet')}</span>
              </div>
            <HistoryFrame history={history} stale={historyStale} height={230} emptyText={t('Pas encore de mesure de consommation.', 'No power reading yet.')}>
              {(h) => {
                const values = present(h.fleet.power);
                if (!values.length) return null;
                const scale = niceScale(Math.max(...values));
                const last = [...h.fleet.power].reverse().find((v) => v != null);
                const hours = h.bucketMs / 3_600_000;
                const kwh = values.reduce((sum, w) => sum + w * hours, 0) / 1000;
                const peak = Math.max(...values);
                const peakIndex = h.fleet.power.indexOf(peak);
                const measuredHours = values.length * hours;
                return (
                  <>
                    <TimeChart
                      buckets={h.buckets}
                      bucketMs={h.bucketMs}
                      series={[{ id: 'power', values: h.fleet.power, emphasis: true }]}
                      area
                      yMax={scale.top}
                      yTicks={scale.ticks}
                      markers={markers}
                      height={230}
                      endLabel={last != null ? `${Math.round(last)} W` : undefined}
                      columnTitle={(i) => {
                        const w = h.fleet.power[i];
                        const hr = h.fleet.hashrate[i];
                        return `${bucketLabel(h, i, lang)}\n${w == null ? t('Pas de mesure', 'No data') : `${Math.round(w)} W${hr ? ` · ${(w / hr).toFixed(1)} J/TH` : ''}`}`;
                      }}
                      gapLabel={t('Pas de mesure', 'No data')}
                      ariaLabel={t(`Consommation de la flotte sur ${rangeText}`, `Fleet power draw over ${rangeText}`)}
                      lang={lang}
                    />
                    <div className="grid grid-cols-3 gap-3 mt-3 pt-3 border-t border-white/[0.07]">
                      <div>
                        <div className="kicker-sm">{t('Énergie mesurée', 'Measured energy')}</div>
                        <div className="num-sub mt-1">{kwh.toFixed(kwh >= 10 ? 1 : 2)} kWh</div>
                        <div className="text-[11px] text-slate-500">{t(`sur ${measuredHours.toFixed(1)} h de mesures`, `over ${measuredHours.toFixed(1)} h of data`)}</div>
                      </div>
                      <div>
                        <div className="kicker-sm">{t('Moyenne', 'Average')}</div>
                        <div className="num-sub mt-1">{Math.round(meanOf(h.fleet.power) || 0)} W</div>
                      </div>
                      <div>
                        <div className="kicker-sm">{t('Pointe', 'Peak')}</div>
                        <div className="num-sub mt-1">{Math.round(peak)} W</div>
                        {peakIndex >= 0 && <div className="text-[11px] text-slate-500">{bucketLabel(h, peakIndex, lang)}</div>}
                      </div>
                    </div>
                    {energy && energy.month.kwh > 0 && (
                      <EnergyBill energy={energy} />
                    )}
                  </>
                );
              }}
            </HistoryFrame>
            </>
          )}
        </div>
      </section>

      {/* Ce qui s'est passe, puis la chance : derniers evenements et loterie solo. */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 stagger">

          {/* Recent Alerts Feed */}
          <div className="nova-glass p-6 flex-1 max-h-[360px] flex flex-col">
            <div className="flex items-start justify-between mb-5 border-b border-white/[0.07] pb-3">
              <div>
                <div className="kicker">{t('Flux en direct', 'Live feed')}</div>
                <h3 className="panel-title">{t('Derniers événements', 'Latest events')}</h3>
                {/* Meme verdict que l'en-tete : ce qui est en cours, pas l'historique. */}
                {feedLoaded && (
                  <div className={`mt-1 text-[12px] ${alertsCount ? 'text-rose-400' : 'text-emerald-400'}`}>
                    {alertsCount
                      ? t(`${alertsCount} alerte${alertsCount > 1 ? 's' : ''} en cours`, `${alertsCount} active alert${alertsCount > 1 ? 's' : ''}`)
                      : t('Aucune alerte en cours', 'No active alert')}
                  </div>
                )}
              </div>
              <Link href="/alerts" className="focus-ring text-[11px] uppercase font-semibold text-btc-500 hover:text-white transition-colors">
                {t('Tout voir', 'View all')} →
              </Link>
            </div>
            <div className="space-y-5 overflow-y-auto flex-1 pr-2 pb-2">
              {feedLoaded && feedList.length === 0 && (
                <div className="text-xs text-slate-500 font-sans">{t('Aucun événement récent.', 'No recent events.')}</div>
              )}
              {feedList.map((item) => {
                const tone = FEED_TONES[item.type] || FEED_TONES['daily-report'];
                const names = item.miners.map((m) => nameOf(m.id, m.name));
                const resolved = PROBLEM_TYPES.has(item.type) && item.resolved;
                const past = resolved || isStale(item, feedAt);
                const text = feedText(item, names, { resolved, past }, t);
                const sinceDay = new Date(item.since).toDateString() !== new Date(feedAt || item.since).toDateString();
                return (
                  <div key={item.key} className="flex gap-3">
                    <div className="mt-1"><div className={`w-1.5 h-1.5 rounded-full ${past ? 'bg-slate-600' : tone.dot}`} /></div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2 mb-1">
                        <span className={`text-[11px] font-mono font-semibold border px-1 py-0.5 rounded ${past ? 'bg-white/[0.03] text-slate-400 border-white/10' : tone.chip}`}>{t(tone.label, tone.labelEn)}</span>
                        {resolved && (
                          <span className="text-[11px] font-mono font-semibold border px-1 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border-emerald-500/20">{t('RÉSOLU', 'RESOLVED')}</span>
                        )}
                        <span className="text-[11px] text-slate-500 font-mono">{formatTime(item.ts, lang)}</span>
                      </div>
                      <p className={`text-xs whitespace-normal break-words ${past ? 'text-slate-400' : 'text-slate-300'}`}>{text}</p>
                      {item.sends > 1 && (
                        <p className="mt-0.5 text-[11px] text-slate-500">
                          {t(`Signalé ${sinceDay ? 'le' : 'à'} ${clockLabel(item.since, lang, sinceDay)}, puis rappelé ${item.sends - 1} fois`, `Reported ${sinceDay ? 'on' : 'at'} ${clockLabel(item.since, lang, sinceDay)}, then reminded ${item.sends - 1} time${item.sends > 2 ? 's' : ''}`)}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Probabilité de bloc (loterie solo) */}
          <div className="nova-glass p-6">
            <div className="mb-3">
              <div className="kicker flex items-center gap-2">
                <Dices className="w-3.5 h-3.5 text-copper-500" /> {t('Probabilité de bloc', 'Block odds')}
              </div>
              <h3 className="panel-title">{t('Loterie solo', 'Solo lottery')}</h3>
              {/* Sous le titre plutôt qu'à sa droite, où la colonne étroite
                  la coupait en trois lignes. */}
              {lottery && (
                <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500 font-mono">
                  <CoinLogo coin={lottery.coin} size={13} />
                  {t(COIN_LABELS[lottery.coin][0], COIN_LABELS[lottery.coin][1])} · {lottery.ths.toFixed(1)} TH/s · {t(`${lottery.miners} mineur${lottery.miners > 1 ? 's' : ''}`, `${lottery.miners} miner${lottery.miners > 1 ? 's' : ''}`)}
                </div>
              )}
            </div>
            {/* Une loterie par monnaie, chacune contre sa propre difficulte. */}
            {lotteries.length > 1 && (
              <div className="flex flex-wrap gap-1.5 mb-3" role="group" aria-label={t('Monnaie', 'Coin')}>
                {lotteries.map((l) => (
                  <button
                    key={l.coin}
                    type="button"
                    onClick={() => setLotteryCoin(l.coin)}
                    aria-pressed={lottery?.coin === l.coin}
                    disabled={!l.odds}
                    className={`focus-ring inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[12px] transition-colors disabled:opacity-50 ${
                      lottery?.coin === l.coin ? 'bg-btc-500/15 border-btc-500/30 text-btc-400' : 'border-white/10 text-slate-400 hover:text-slate-200'
                    }`}
                    title={l.odds ? undefined : t('Difficulté de ce réseau inconnue : pas de calcul', 'This network’s difficulty is unknown: no estimate')}
                  >
                    <CoinLogo coin={l.coin} size={14} />
                    {t(COIN_LABELS[l.coin][0], COIN_LABELS[l.coin][1])} · {l.ths.toFixed(1)} TH/s
                  </button>
                ))}
              </div>
            )}
            <p className="text-[13px] leading-relaxed text-slate-400 font-sans mt-0 mb-4">
              {t('Chance de trouver au moins un bloc en minant en continu au hashrate actuel — le solo est une loterie, chaque hash est un ticket.', 'Odds of finding at least one block mining continuously at the current hashrate — solo is a lottery, every hash is a ticket.')}
            </p>
            {!blockOdds ? (
              <div className="text-xs text-slate-600 font-sans">
                {t('En attente du hashrate et de la difficulté réseau...', 'Waiting for hashrate and network difficulty...')}
              </div>
            ) : (
              <>
                {/* Barres a l'echelle reelle, de 0 a 100 % : relatives a la
                    plus longue, « 10 ans » paraissait plein pour 1 % de
                    chance. Un trait de 2 px montre seulement ou elles partent. */}
                <div className="space-y-2.5">
                  {blockOdds.horizons.map((h) => (
                    <div key={h.labelEn} className="flex items-center gap-3">
                      <span className="text-[11px] font-sans text-slate-400 w-16 sm:w-20 shrink-0">{t(h.labelFr, h.labelEn)}</span>
                      <div className="flex-1 h-1 bg-white/10 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-btc-500 rounded-full"
                          style={{ width: `${h.p * 100}%`, minWidth: 2 }}
                        />
                      </div>
                      <span className="text-[11px] font-mono font-semibold text-slate-200 w-20 sm:w-24 text-right shrink-0">
                        {fmtOdds(h.p)}
                      </span>
                    </div>
                  ))}
                  <div className="flex items-center gap-3" aria-hidden="true">
                    <span className="w-16 sm:w-20 shrink-0" />
                    <div className="flex-1 relative h-3.5 text-[11px] font-mono text-slate-500">
                      <span className="absolute left-0">0 %</span>
                      <span className="absolute left-1/2 -translate-x-1/2 hidden sm:block">50 %</span>
                      <span className="absolute right-0">100 %</span>
                    </div>
                    <span className="w-20 sm:w-24 shrink-0" />
                  </div>
                </div>
                <div className="mt-4 pt-3 border-t border-white/5 text-[11px] font-mono text-slate-500">
                  {t('Temps moyen statistique', 'Statistical mean time')} :{' '}
                  <span className="text-btc-500 font-semibold">
                    {blockOdds.expectedYears >= 1
                      ? `≈ ${fmtCompact(Math.round(blockOdds.expectedYears))} ${t('an', 'yr')}${blockOdds.expectedYears >= 2 ? 's' : ''}`
                      : `≈ ${Math.max(1, Math.round(blockOdds.expectedYears * 12))} ${t('mois', 'months')}`}
                  </span>
                </div>
                {/* Le record face a un bloc : la jauge la plus parlante en solo. */}
                {lottery?.record && (() => {
                  const { diff, difficulty, pct, minerId, minerName } = lottery.record;
                  const pctText = pct >= 1 ? t('un bloc !', 'a block!') : `${(pct * 100).toFixed(pct < 0.01 ? 3 : 1)} %`;
                  const coin = t(COIN_LABELS[lottery.coin][0], COIN_LABELS[lottery.coin][1]);
                  return (
                    <div className="mt-3 pt-3 border-t border-white/5">
                      <div className="flex items-baseline justify-between gap-2 text-[12px]">
                        <span className="text-slate-400 font-sans">{t('Meilleure part face à un bloc', 'Best share vs a block')}</span>
                        <span className="font-mono font-semibold text-slate-100">{pctText}</span>
                      </div>
                      <div
                        className="mt-1.5 h-1.5 bg-white/10 rounded-full overflow-hidden"
                        role="img"
                        aria-label={t(`Meilleure part à ${pctText} de la difficulté d’un bloc`, `Best share at ${pctText} of a block’s difficulty`)}
                      >
                        <div className="h-full bg-btc-500 rounded-full" style={{ width: `${Math.min(100, pct * 100)}%`, minWidth: 2 }} />
                      </div>
                      <p className="mt-1.5 mb-0 text-[11px] text-slate-500 font-sans">
                        {t(
                          `${formatDiff(diff)} par ${nameOf(minerId, minerName)}, contre ${formatDiff(difficulty)} pour un bloc ${coin}. À 100 %, c’était un bloc.`,
                          `${formatDiff(diff)} by ${nameOf(minerId, minerName)}, against ${formatDiff(difficulty)} for a ${coin} block. At 100%, it would have been a block.`,
                        )}
                      </p>
                    </div>
                  );
                })()}
              </>
            )}
          </div>

      </div>

      </div>

      {seriesOpen && <FirmwareSeriesDialog state={firmwareSeries} onClose={() => setSeriesOpen(false)} />}

      {/* Modal d'ajout manuel d'un mineur par IP */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" data-modal-overlay onClick={() => { if (!addBusy) setShowAdd(false); }}>
          <div className="absolute inset-0 bg-obsidian-950/70 backdrop-blur-sm" />
          <div
            ref={addDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-miner-title"
            tabIndex={-1}
            className="relative w-full max-w-md nova-glass rounded-2xl p-6 focus:outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 mb-1">
              <Plus className="w-5 h-5 text-btc-500" />
              <h3 id="add-miner-title" className="text-base font-semibold text-slate-100">{t('Ajouter un mineur', 'Add a miner')}</h3>
              <button type="button" onClick={() => setShowAdd(false)} aria-label={t('Fermer', 'Close')} className="focus-ring ml-auto p-1 text-slate-500 hover:text-slate-200"><X className="w-4 h-4" /></button>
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
                <label htmlFor="add-miner-ip" className="block text-[12px] text-slate-400 mb-1.5">{t('Adresse IP', 'IP address')}</label>
                <input
                  id="add-miner-ip"
                  value={addIp}
                  onChange={(e) => setAddIp(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void runAdd(); }}
                  placeholder="192.168.1.50"
                  autoFocus
                  className="focus-ring w-full bg-obsidian-950 border border-white/10 rounded-lg py-2 px-3 text-sm text-slate-200 font-mono"
                />
              </div>
              <div>
                <label htmlFor="add-miner-port" className="block text-[12px] text-slate-400 mb-1.5">{t('Port', 'Port')} <span className="text-slate-600">({t('optionnel', 'optional')})</span></label>
                <input
                  id="add-miner-port"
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

/**
 * Cadre d'un graphique d'historique : squelette au premier chargement, dessin
 * precedent estompe pendant un changement de periode (pas de saut), message
 * quand il n'y a rien a montrer.
 */
function HistoryFrame({
  history,
  stale,
  height,
  emptyText,
  children,
}: {
  history: FleetHistory | null;
  stale: boolean;
  height: number;
  emptyText: string;
  children: (history: FleetHistory) => React.ReactNode;
}) {
  if (!history) return <div className="nova-shimmer rounded bg-white/[0.02]" style={{ height }} />;
  const content = children(history);
  if (!content) {
    return <div className="flex items-center justify-center text-xs text-slate-500" style={{ height }}>{emptyText}</div>;
  }
  return <div className={`transition-opacity ${stale ? 'opacity-50' : ''}`}>{content}</div>;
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
