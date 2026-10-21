import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import Link from 'next/link';
import { MoreHorizontal, ChevronDown, ChevronUp, RefreshCw, Fan, Leaf, Zap, Flame, Sparkles, Search, ArrowLeft, ExternalLink, Settings2, Pencil } from 'lucide-react';
import { appCardStyle as baseCardStyle } from '@/lib/styles';
import { fmtEur, fmtHash, formatDiff as fmtDiff } from '@/lib/format';
import { useLang, useT } from '@/lib/i18n';
import PageTabs from '@/components/PageTabs';
import { Hint, SettingSection } from '@/components/ui';
import { useToast } from '@/components/ToastProvider';
import { useSmartPolling } from '@/lib/use-smart-polling';
import { TimeChart, niceScale, type ChartMarker } from '@/components/charts';
import { CoinLogo, COIN_NAMES, coinOfPool } from '@/components/CoinLogo';
import FirmwareBadge, { useFirmwareStatuses } from '@/components/FirmwareBadge';
import { FirmwareSection, FirmwareUpdateButton, FirmwareUpdateDialog, useFirmwareJob } from '@/components/FirmwareUpdate';
import {
  bucketLabel,
  clockLabel,
  eventLabel as historyEventLabel,
  meanOf,
  present,
  useFleetHistory,
  type FleetHistory,
  type HistoryRange,
} from '@/lib/use-fleet-history';
import { TEMP_CRIT_C, TEMP_WARN_C, tempLevel } from '@/lib/temperature';
import { UndoTuningButton } from '@/components/undo-tuning';
import { buildJournal, type JournalEntry } from '@/lib/miner-journal';
import { ChipPanel } from '@/components/ChipPanel';
import type { ChipReport } from '@/lib/chip-health';
import { REJECT_ALERT_PCT, rejectPctLabel, rejectTone, shareStats } from '@/lib/shares';

type MaintenanceInsight = {
  id: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
};

type DiffAccountRecord = {
  accountKey: string;
  poolUrl: string | null;
  source: string | null;
  bestDiff: number;
  bestDiffAt: number | null;
  lastDiff: number;
  lastDiffAt: number | null;
  diffAccepted: number;
  diffRejected: number;
  updatedAt: number;
};

type DiffRecord = {
  bestDiff: number;
  bestDiffAt: number | null;
  bestDiffAccountKey?: string | null;
  bestDiffPoolUrl?: string | null;
  bestDiffMinerId?: string | null;
  bestDiffMinerName?: string | null;
  lastDiff: number;
  lastDiffAt: number | null;
  lastDiffAccountKey?: string | null;
  lastDiffPoolUrl?: string | null;
  lastDiffMinerId?: string | null;
  lastDiffMinerName?: string | null;
  updatedAt: number;
};

type DiffSummary = {
  minerRecord: DiffRecord | null;
  accountRecords: DiffAccountRecord[];
  globalRecord: DiffRecord | null;
};

/** Loosely-typed miner identity coming from config or the status endpoint. */
type ConfigMiner = { id: string; name: string; port?: number; ip?: string; model?: string; group?: string };

/** Hardware block from /api/miner/status — mixed string/number fields. */
type Hardware = {
  MAC?: string;
  MPO?: string;
  /** Consommation mesuree (W), quel que soit le protocole ; null si inconnue. */
  PowerW?: number | null;
  WORKMODE?: string;
  TAvg?: number;
  FanR?: number;
  FanP?: number;
  FanPct?: number;
};

type StatusData = {
  miner?: { name?: string; model?: string; ip?: string; group?: string; port?: number };
  model?: string;
  firmware?: string;
  description?: string;
  offline?: boolean;
  source?: string;
  summary?: Record<string, number>;
  devs?: Array<Record<string, unknown>>;
  pools?: Array<Record<string, string | number>>;
  hardware?: Hardware;
  rawStats?: unknown;
  maintenanceInsights?: MaintenanceInsight[];
  diffRecords?: DiffSummary;
};

/** Ce que la fiche lit de /api/miner/fleet pour ce mineur. */
type FleetEntry = {
  id: string;
  group?: string;
  online: boolean;
  powerMode?: 'mining' | 'idle' | 'stopped';
  /** Puce en pause (AxeOS 2.15+) ; absent quand le firmware ne sait pas s'arreter. */
  miningPaused?: boolean;
  /** Carte coupee (firmware NerdQAxe : commande d'arret ou surchauffe) ; absent ailleurs. */
  shutdown?: boolean;
  capabilities?: string[];
  frequencyMHz?: number;
  coreVoltageMV?: number;
  stats?: { uptimeRatio?: number; healthScore?: number } | null;
  /** Detail par puce de la derniere mesure (lib/chip-health). */
  chips?: ChipReport | null;
};

type EnergyTotals = { kwh: number; eur: number; estimatedKwh: number };
type EnergyReport = {
  tariff: { offer: string; offerEn: string };
  miners: Record<string, { today: EnergyTotals; month: EnergyTotals }>;
};

type MinerEvent = {
  ts: number;
  type: string;
  category: 'system' | 'action' | 'alert' | 'maintenance';
  severity: 'info' | 'success' | 'warning' | 'critical';
  minerId: string;
  minerName: string;
  message: string;
  metadata?: Record<string, string | number | boolean | null>;
};

type Tab = 'overview' | 'controls' | 'journal' | 'settings';

/** Periodes des courbes, jusqu'a « Tout » (resume horaire garde sans limite). */
const RANGES: Array<{ id: HistoryRange; fr: string; en: string }> = [
  { id: '1h', fr: '1 h', en: '1 h' },
  { id: '6h', fr: '6 h', en: '6 h' },
  { id: '24h', fr: '24 h', en: '24 h' },
  { id: '7d', fr: '7 j', en: '7 d' },
  { id: '30d', fr: '30 j', en: '30 d' },
  { id: 'all', fr: 'Tout', en: 'All' },
];
const HISTORY_POINTS = 72;

/** Ce qui touche a la frequence ou a la tension : un reglage plus recent rend l'ancien inannulable. */
const TUNING_TYPES = new Set(['control-frequency', 'control-voltage', 'control-mode', 'oc-apply', 'oc-revert']);

function appCardStyle(radius = 24, padding = '20px 22px'): React.CSSProperties {
  return { ...baseCardStyle(radius, padding), marginBottom: 14 };
}

const cardStyle: React.CSSProperties = appCardStyle(26, '20px 22px');
const labelStyle: React.CSSProperties = { fontSize: 12.5, color: 'var(--muted)', marginBottom: 4 };
const valueStyle: React.CSSProperties = { fontSize: 14.5, color: 'var(--foreground)', fontWeight: 500 };

function fmtUptime(elapsed: number) {
  if (!elapsed) return '—';
  const h = Math.floor(elapsed / 3600);
  const m = Math.floor((elapsed % 3600) / 60);
  return `${h}h ${m}m`;
}

function fmtWhen(ts: number | null | undefined) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString();
}

/** Derniere valeur mesuree d'une serie, ou null. */
function lastOf(values: (number | null)[] | undefined): number | null {
  if (!values) return null;
  for (let i = values.length - 1; i >= 0; i -= 1) if (values[i] != null) return values[i];
  return null;
}

/**
 * La page attend l'identifiant de l'URL (absent au premier rendu d'une page
 * statique) : la fiche elle-meme le recoit toujours renseigne.
 */
export default function MinerDetailPage() {
  const router = useRouter();
  const t = useT();
  const id = typeof router.query.id === 'string' ? router.query.id : null;
  if (!id) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-24 text-slate-400" role="status">
        <RefreshCw className="w-5 h-5 animate-spin text-btc-500" />
        <span className="text-[13.5px]">{t('Connexion au mineur…', 'Reaching the miner…')}</span>
      </div>
    );
  }
  return <MinerDetail key={id} id={id} />;
}

function MinerDetail({ id }: { id: string }) {
  const router = useRouter();
  const t = useT();
  const { lang } = useLang();
  const [data, setData] = useState<StatusData | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<Tab>('overview');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Côté où s'ouvre le menu « … » : sur téléphone, le bouton passe à la ligne
  // à gauche, et un menu calé à sa droite sortait de l'écran.
  const [menuAlign, setMenuAlign] = useState<'left' | 'right'>('right');
  const [restartConfirm, setRestartConfirm] = useState(false);
  const [removeConfirm, setRemoveConfirm] = useState(false);
  const { toast } = useToast();
  const [removing, setRemoving] = useState(false);
  const [settingsForm, setSettingsForm] = useState({ name: '', group: '', port: '4028' });
  const [savingSettings, setSavingSettings] = useState(false);
  // Le formulaire se remplit une fois, avec la premiere source arrivee
  // (configuration ou statut) ; ensuite il appartient a l'utilisateur.
  const formFilled = useRef(false);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [miners, setMiners] = useState<ConfigMiner[]>([]);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [range, setRange] = useState<HistoryRange>('24h');
  const [events, setEvents] = useState<MinerEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [eventsVersion, setEventsVersion] = useState(0);
  const [energy, setEnergy] = useState<EnergyReport | null>(null);
  const [fanMode, setFanMode] = useState<'low' | 'medium' | 'high' | null>(null);
  const [fanLoading, setFanLoading] = useState(false);
  const [fanFeedback, setFanFeedback] = useState<string | null>(null);
  const [perfMode, setPerfMode] = useState<'low' | 'normal' | 'high' | null>(null);
  const [perfLoading, setPerfLoading] = useState(false);
  const [perfFeedback, setPerfFeedback] = useState<string | null>(null);
  const [autoMode, setAutoMode] = useState(false);
  const [autoLoading, setAutoLoading] = useState(false);
  const [autoFeedback, setAutoFeedback] = useState<string | null>(null);
  // Heure courante des « il y a 5 min » du journal : relue toutes les 30 s,
  // jamais pendant le rendu.
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 30_000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, []);

  useEffect(() => {
    const fetchStatus = async () => {
      try {
        // lang : le diagnostic de maintenance est rédigé par le serveur.
        const res = await fetch(`/api/miner/status?minerId=${encodeURIComponent(id)}&lang=${lang}`);
        // Une reponse en erreur termine aussi le chargement : sans ca, un
        // mineur inconnu laissait la page vide indefiniment.
        if (!res.ok) { setLoading(false); return; }
        const json: StatusData = await res.json();
        setData(json);
        setLoading(false);
        if (!formFilled.current && json.miner?.name) {
          formFilled.current = true;
          setSettingsForm({ name: json.miner.name, group: json.miner.group || '', port: String(json.miner.port || 4028) });
        }
      } catch { setLoading(false); }
    };
    const loadConfig = async () => {
      const res = await fetch('/api/miner/config').catch(() => null);
      setConfigLoaded(true);
      if (!res?.ok) return;
      const json = await res.json();
      setMiners(json.miners || []);
      const m = (json.miners || []).find((mn: ConfigMiner) => mn.id === id);
      if (m && !formFilled.current) {
        formFilled.current = true;
        setSettingsForm({ name: m.name, group: m.group || '', port: String(m.port || 4028) });
      }
    };
    fetchStatus();
    loadConfig();
    const timer = setInterval(fetchStatus, 6000);
    return () => clearInterval(timer);
  }, [id, lang]);

  // La flotte (deja chargee par le tableau de bord) : groupe, veille,
  // frequence et tension actuelles, disponibilite et sante sur 24 h.
  const fetchFleet = useCallback(async () => {
    const res = await fetch('/api/miner/fleet');
    if (!res.ok) throw new Error('Flotte indisponible');
    return await res.json() as { fleet?: FleetEntry[] };
  }, []);
  const { data: fleetData } = useSmartPolling(fetchFleet, { intervalMs: 30_000, cacheKey: 'fleet' });
  const fleetEntry = fleetData?.fleet?.find((m) => m.id === id);
  // Mise a jour du firmware : celle de ce mineur (en cours ou finie), et la
  // version publiee, en pastille dans l'en-tete, relue a la fin d'un envoi.
  const firmwareOta = useFirmwareJob(id);
  const firmwareStatuses = useFirmwareStatuses(firmwareOta.job?.finishedAt);
  const [firmwareOpen, setFirmwareOpen] = useState(false);
  // Arrivee depuis la pastille du tableau de bord (?firmware=1) : la fenetre s'ouvre.
  const firmwareFromLink = router.query.firmware === '1';
  const closeFirmware = () => {
    setFirmwareOpen(false);
    if (firmwareFromLink) void router.replace(`/miners/${encodeURIComponent(id)}`, undefined, { shallow: true });
  };

  // Courbes de ce seul mineur, detail compris.
  const { history, stale: historyStale, refetch: refetchHistory } = useFleetHistory(range, HISTORY_POINTS, id);

  // Cout reel de son electricite (60 s).
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('/api/miner/energy');
        if (!res.ok) return;
        const json = await res.json() as EnergyReport;
        if (!cancelled) setEnergy(json);
      } catch { /* ignore */ }
    };
    void load();
    const timer = setInterval(load, 60_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (tab !== 'journal') return;

    let active = true;
    const loadEvents = async () => {
      setEventsLoading(true);
      try {
        const res = await fetch(`/api/miner/events?minerId=${encodeURIComponent(id)}&limit=100`);
        if (!res.ok) return;
        const json = await res.json();
        if (active) setEvents(json.events || []);
      } catch {
        /* ignore */
      } finally {
        if (active) setEventsLoading(false);
      }
    };

    loadEvents();
    const timer = setInterval(loadEvents, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [id, tab, eventsVersion]);

  const journal = useMemo(() => buildJournal(events), [events]);

  const miner = data?.miner || miners.find((m) => m.id === id);
  const summary = data?.summary;
  const hardware = data?.hardware;
  const pools = data?.pools || [];
  const activePool = pools.find((p) => p['Stratum Active']) || pools[0];
  // Monnaie minée (logo dans l'en-tête), d'après l'adresse du pool actif.
  const activePoolUrl = typeof activePool?.URL === 'string' ? activePool.URL : '';
  const activeCoin = coinOfPool(activePoolUrl);
  const elapsed = summary?.Elapsed || 0;
  const hrParts = summary?.['MHS 1m'] ? fmtHash(summary['MHS 1m'] / 1_000_000).split(' ') : null;
  // Partages refuses : rejetes et perimes (lib/shares ; AxeOS range les
  // perimes dans ses rejets, ses raisons de rejet les distinguent).
  const shares = shareStats({ accepted: summary?.Accepted, rejected: summary?.Rejected, stale: summary?.Stale }, fleetEntry?.chips?.rejectReasons);
  const rejectLabel = rejectPctLabel(shares, t);
  const sharesTone = rejectTone(shares.pct);
  const tempAvg = hardware?.TAvg ?? 0;
  // Consommation mesuree par le mineur, ou rien : jamais d'estimation affichee
  // comme une mesure (avant : 90 W pour tout AxeOS et tout mineur hors ligne).
  const powerW = typeof hardware?.PowerW === 'number' && hardware.PowerW > 0
    ? hardware.PowerW
    : hardware?.MPO ? parseFloat(hardware.MPO) || 0 : 0;
  const fanRpm = hardware?.FanR ?? 0;
  const fanPct = fanRpm > 0 ? Math.round(Math.min(100, (fanRpm / 6000) * 100)) : (hardware?.FanP ?? hardware?.FanPct ?? 0);
  const isOnline = !data?.offline;
  const currentWorkmode = hardware?.WORKMODE;
  const detectedPerfMode = currentWorkmode === '0' ? 'low' : currentWorkmode === '2' ? 'high' : currentWorkmode === '1' ? 'normal' : null;
  const chipTemps = (() => {
    if (!data?.devs?.length) return [];
    const temps: number[] = [];
    for (const dev of data.devs) {
      for (const key of Object.keys(dev || {})) {
        if (/^Temp\d+|^Chip Temp/i.test(key)) {
          const v = Number(dev[key]);
          if (!isNaN(v) && v > 0) temps.push(v);
        }
      }
    }
    return temps;
  })();

  const restart = async () => {
    // Premier clic : on demande confirmation, sans rien envoyer. Un
    // redémarrage coupe le minage une minute, ça ne se fait pas par mégarde.
    if (!restartConfirm) {
      setRestartConfirm(true);
      setTimeout(() => setRestartConfirm(false), 4000);
      return;
    }
    setRestartConfirm(false);
    setActionLoading(true);
    try {
      const res = await fetch('/api/miner/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reboot', minerId: id }),
      });
      if (!res.ok) throw new Error('reboot failed');
      toast('success', t('Redémarrage lancé : le mineur revient dans une minute environ.', 'Reboot started: the miner will be back in about a minute.'));
    } catch {
      toast('error', t('Le redémarrage a échoué', 'Reboot failed'));
    } finally {
      setActionLoading(false);
    }
  };

  const removeMiner = async () => {
    if (removing) return;
    setRemoving(true);
    try {
      const res = await fetch('/api/miner/remove', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      if (!res.ok) throw new Error('remove failed');
      router.push('/dashboard');
    } catch {
      setRemoving(false);
      setMenuOpen(false);
    }
  };

  const FAN_PRESETS = { low: 30, medium: 60, high: 100 } as const;
  const FAN_LABELS: Record<'low' | 'medium' | 'high', string> = { low: t('Basse', 'Low'), medium: t('Moyenne', 'Medium'), high: t('Haute', 'High') };

  const setFanPreset = async (preset: 'low' | 'medium' | 'high') => {
    setFanLoading(true);
    setFanFeedback(null);
    try {
      const res = await fetch('/api/miner/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'fan', value: String(FAN_PRESETS[preset]), minerId: id }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || t('Erreur', 'Error'));
      }
      setFanMode(preset);
      setAutoMode(false);
      setFanFeedback(t(`Ventilation → ${FAN_LABELS[preset]} (${FAN_PRESETS[preset]}%)`, `Fan → ${FAN_LABELS[preset]} (${FAN_PRESETS[preset]}%)`));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setFanFeedback(t(`Erreur : ${msg}`, `Error: ${msg}`));
    } finally {
      setFanLoading(false);
      setTimeout(() => setFanFeedback(null), 4000);
    }
  };

  const PERF_PRESETS = {
    low: { value: '0', watt: 65, label: t('Éco', 'Eco'), desc: t('Silencieux · 65 W', 'Quiet · 65 W') },
    normal: { value: '1', watt: 90, label: t('Normal', 'Normal'), desc: t('Standard · 90 W', 'Standard · 90 W') },
    high: { value: '2', watt: 140, label: t('Perf', 'Perf'), desc: t('Performance · 140 W', 'Performance · 140 W') },
  } as const;

  const setPerformanceProfile = async (preset: 'low' | 'normal' | 'high') => {
    setPerfLoading(true);
    setPerfFeedback(null);
    try {
      const res = await fetch('/api/miner/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'mode', value: PERF_PRESETS[preset].value, minerId: id }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || t('Erreur', 'Error'));
      }
      setPerfMode(preset);
      setPerfFeedback(t(`Mode → ${PERF_PRESETS[preset].label} (${PERF_PRESETS[preset].watt}W)`, `Mode → ${PERF_PRESETS[preset].label} (${PERF_PRESETS[preset].watt}W)`));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setPerfFeedback(t(`Erreur : ${msg}`, `Error: ${msg}`));
    } finally {
      setPerfLoading(false);
      setTimeout(() => setPerfFeedback(null), 4000);
    }
  };

  const toggleAutoMode = async () => {
    setAutoLoading(true);
    setAutoFeedback(null);
    const enabling = !autoMode;
    try {
      // Enable/disable smart-speed (auto fan management)
      const res1 = await fetch('/api/miner/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'smart-speed', value: enabling ? '1' : '0', minerId: id }),
      });
      if (!res1.ok) {
        const err = await res1.json().catch(() => ({}));
        throw new Error(err.error || t('Erreur smart-speed', 'smart-speed error'));
      }
      // Set target temp when enabling auto mode
      if (enabling) {
        const res2 = await fetch('/api/miner/control', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'target-temp', value: '75', minerId: id }),
        });
        if (!res2.ok) {
          const err = await res2.json().catch(() => ({}));
          throw new Error(err.error || t('Erreur target-temp', 'target-temp error'));
        }
      }
      setAutoMode(enabling);
      if (enabling) setFanMode(null);
      setAutoFeedback(enabling ? t('Auto activé · Cible 75°C · Ventilo auto', 'Auto on · Target 75°C · Fan auto') : t('Auto désactivé · Ventilo manuel', 'Auto off · Manual fan'));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setAutoFeedback(t(`Erreur : ${msg}`, `Error: ${msg}`));
    } finally {
      setAutoLoading(false);
      setTimeout(() => setAutoFeedback(null), 4000);
    }
  };

  // Nom, groupe et port de ce seul mineur : la configuration des autres
  // n'est ni relue ni reecrite.
  const saveSettings = async () => {
    if (savingSettings) return;
    setSavingSettings(true);
    try {
      const res = await fetch('/api/miner/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          minerId: id,
          name: settingsForm.name,
          group: settingsForm.group,
          port: Number(settingsForm.port) || 4028,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'save failed');
      const saved = json.miner as { name: string; group: string | null; port: number };
      setMiners((list) => list.map((m) => (m.id === id ? { ...m, name: saved.name, group: saved.group || undefined, port: saved.port } : m)));
      setData((d) => (d ? { ...d, miner: { ...d.miner, name: saved.name, group: saved.group || undefined, port: saved.port } } : d));
      setSettingsForm({ name: saved.name, group: saved.group || '', port: String(saved.port) });
      toast('success', t('Réglages du mineur enregistrés', 'Miner settings saved'));
    } catch (e) {
      const msg = e instanceof Error && e.message !== 'save failed' ? e.message : '';
      toast('error', msg || t('Échec de l’enregistrement', 'Save failed'));
    } finally {
      setSavingSettings(false);
    }
  };

  // Groupes deja utilises dans la flotte, proposes a la saisie.
  const knownGroups = [...new Set([...miners, ...(fleetData?.fleet ?? [])].map((m) => m.group).filter((g): g is string => Boolean(g)))]
    .sort((a, b) => a.localeCompare(b));

  // Courbes de ce mineur (la reponse ne contient que lui).
  const curves = history?.miners.find((m) => m.id === id) ?? null;
  const detail = curves?.detail;
  const expectedNow = lastOf(detail?.expectedTHs);
  const vrNow = lastOf(detail?.vrTemp);
  const markers: ChartMarker[] = useMemo(() => (history?.events ?? []).map((event) => ({
    ts: event.ts,
    label: `${clockLabel(event.ts, lang, range === '7d' || range === '30d' || range === 'all')} · ${historyEventLabel(event, t)}`,
    title: `${clockLabel(event.ts, lang, range === '7d' || range === '30d' || range === 'all')} · ${historyEventLabel(event, t)}`,
  })), [history, lang, range, t]);

  if ((loading || !configLoaded) && !data) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-24 text-slate-400" role="status">
        <RefreshCw className="w-5 h-5 animate-spin text-btc-500" />
        <span className="text-[13.5px]">{t('Connexion au mineur…', 'Reaching the miner…')}</span>
      </div>
    );
  }

  // Ni reponse du mineur, ni trace dans la configuration : lien perime ou
  // machine retiree. On le dit, et on propose un chemin de retour.
  if (!data && !miners.some((m) => m.id === id)) {
    return (
      <div className="flex flex-col items-center justify-center text-center gap-3 py-24 max-w-md mx-auto">
        <div className="setting-section-icon"><Search className="w-[18px] h-[18px]" /></div>
        <h2 className="text-[17px] font-semibold text-slate-100">{t('Mineur introuvable', 'Miner not found')}</h2>
        <p className="text-[13.5px] text-slate-400 leading-relaxed">
          {t('Il a peut-être été retiré de la flotte, ou ce lien est ancien. Retrouve tes machines sur le tableau de bord.', 'It may have been removed from the fleet, or this link is outdated. Find your machines on the dashboard.')}
        </p>
        <Link href="/dashboard" className="btn-secondary focus-ring mt-2">{t('Retour au tableau de bord', 'Back to the dashboard')}</Link>
      </div>
    );
  }

  const eventColor = (severity: MinerEvent['severity']) => {
    if (severity === 'critical') return { bg: 'rgba(239,68,68,0.12)', border: 'rgba(239,68,68,0.25)', color: 'var(--danger)' };
    if (severity === 'warning') return { bg: 'rgba(251,146,60,0.12)', border: 'rgba(251,146,60,0.25)', color: 'var(--accent-strong)' };
    if (severity === 'success') return { bg: 'rgba(34,197,94,0.12)', border: 'rgba(34,197,94,0.25)', color: 'var(--success)' };
    return { bg: 'rgba(96,165,250,0.12)', border: 'rgba(96,165,250,0.25)', color: 'var(--info)' };
  };

  const eventLabel = (event: MinerEvent) => {
    if (event.type === 'oc-apply' || event.type === 'oc-revert') return t('Réglage', 'Tuning');
    if (event.type.startsWith('firmware-')) return 'Firmware';
    if (event.type === 'rename') return t('Identité', 'Identity');
    if (event.category === 'alert') return t('Alerte', 'Alert');
    if (event.category === 'maintenance') return t('Maintenance', 'Maintenance');
    if (event.category === 'action') return t('Action', 'Action');
    return t('Système', 'System');
  };

  /** Les evenements que l'application ecrit elle-meme, dits dans la langue de l'interface. */
  const describeEvent = (event: MinerEvent): string => {
    const m = event.metadata || {};
    // Évènements des automatismes : le serveur range aussi leur version française.
    if (typeof m.messageFr === 'string') return t(m.messageFr, event.message);
    if (event.type === 'oc-apply' && m.toFreq) {
      return t(
        `Fréquence et tension : ${m.fromFreq} MHz / ${m.fromVolt} mV → ${m.toFreq} MHz / ${m.toVolt} mV`,
        `Frequency and voltage: ${m.fromFreq} MHz / ${m.fromVolt} mV → ${m.toFreq} MHz / ${m.toVolt} mV`,
      );
    }
    if (event.type === 'oc-revert' && m.freq) {
      return t(`Réglage annulé : retour à ${m.freq} MHz / ${m.volt} mV`, `Tuning undone: back to ${m.freq} MHz / ${m.volt} mV`);
    }
    if (event.type === 'rename' && 'newName' in m) {
      const parts: string[] = [];
      if (m.oldName !== m.newName) parts.push(t(`Renommé « ${m.oldName} » → « ${m.newName} »`, `Renamed “${m.oldName}” → “${m.newName}”`));
      if ((m.oldGroup ?? null) !== (m.newGroup ?? null)) {
        parts.push(m.newGroup
          ? t(`Rangé dans le groupe « ${m.newGroup} »`, `Moved to group “${m.newGroup}”`)
          : t(`Sorti du groupe « ${m.oldGroup} »`, `Removed from group “${m.oldGroup}”`));
      }
      if (m.oldPort !== m.newPort) parts.push(t(`Port ${m.oldPort} → ${m.newPort}`, `Port ${m.oldPort} → ${m.newPort}`));
      if (parts.length) return parts.join(' · ');
    }
    return event.message;
  };

  /** Duree lisible d'une panne : « 45 min », « 8 h 50 », « 2 j 3 h ». */
  const lastedLabel = (ms: number) => {
    const minutes = Math.max(1, Math.round(ms / 60_000));
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} h ${String(minutes % 60).padStart(2, '0')}`;
    return t(`${Math.floor(hours / 24)} j ${hours % 24} h`, `${Math.floor(hours / 24)} d ${hours % 24} h`);
  };

  /** Comment la veille a ete obtenue (metadata.method des evenements de veille). */
  const howFr = (event: MinerEvent) => (event.metadata?.method === 'pause' ? ' : puce arrêtée'
    : event.metadata?.method === 'shutdown' ? ' : carte coupée'
      : event.metadata?.method === 'slow' ? ' : ralenti au minimum' : '');
  const howEn = (event: MinerEvent) => (event.metadata?.method === 'pause' ? ': chip stopped'
    : event.metadata?.method === 'shutdown' ? ': board powered down'
      : event.metadata?.method === 'slow' ? ': slowed to the minimum' : '');

  /** Une ligne du journal, dans la langue de l'interface pour ce que l'application ecrit. */
  const describeEntry = (entry: JournalEntry<MinerEvent>): string => {
    const { event, tuning } = entry;
    if (tuning) {
      if (tuning.frequencyMHz && tuning.coreVoltageMV) {
        return t(`Fréquence et tension : ${tuning.frequencyMHz} MHz / ${tuning.coreVoltageMV} mV`, `Frequency and voltage: ${tuning.frequencyMHz} MHz / ${tuning.coreVoltageMV} mV`);
      }
      return tuning.frequencyMHz
        ? t(`Fréquence réglée sur ${tuning.frequencyMHz} MHz`, `Frequency set to ${tuning.frequencyMHz} MHz`)
        : t(`Tension réglée sur ${tuning.coreVoltageMV} mV`, `Core voltage set to ${tuning.coreVoltageMV} mV`);
    }
    switch (event.type) {
      case 'alert-offline': {
        const group = /(\d+) (?:mineurs|miners)/.exec(event.message);
        return group
          ? t(`Ne répond plus (panne groupée de ${group[1]} mineurs).`, `Not responding (group outage of ${group[1]} miners).`)
          : t('Ne répond plus. Vérifie son alimentation, son câble ou son Wi-Fi.', 'Not responding. Check its power, cable or Wi-Fi.');
      }
      case 'alert-offline-resolved':
        return entry.lastedMs
          ? t(`De nouveau en ligne, après ${lastedLabel(entry.lastedMs)} de panne.`, `Back online after a ${lastedLabel(entry.lastedMs)} outage.`)
          : t('De nouveau en ligne.', 'Back online.');
      case 'control-reboot':
        return t('Redémarrage demandé.', 'Reboot requested.');
      case 'control-pause':
        return t('Puce arrêtée (pause d’AxeOS).', 'Chip stopped (AxeOS pause).');
      case 'control-resume':
        return t('Puce relancée.', 'Chip restarted.');
      case 'control-shutdown':
        return t('Carte coupée (arrêt du NerdQAxe).', 'Board powered down (NerdQAxe shutdown).');
      case 'power-schedule':
        return event.message === 'Scheduled resume'
          ? t('Reprise programmée : fin de la veille.', 'Scheduled resume: idle is over.')
          : t(`Mise en veille programmée${howFr(event)}.`, `Scheduled idle${howEn(event)}.`);
      case 'power':
        if (event.message === 'Resumed by user') return t('Minage repris à la main.', 'Mining resumed by hand.');
        if (event.message === 'Set idle by user') return t(`Mis en veille à la main${howFr(event)}.`, `Set idle by hand${howEn(event)}.`);
        if (event.message === 'Stopped by user') return t(`Arrêté à la main${howFr(event)}.`, `Stopped by hand${howEn(event)}.`);
        return event.message;
      default:
        return describeEvent(event);
    }
  };

  /** Un reglage d'overclock se defait tant qu'aucun autre n'est passe depuis. */
  const undoStateOf = (event: MinerEvent): 'undoable' | 'undone' | 'replaced' | null => {
    const batch = event.metadata?.batch;
    if (event.type !== 'oc-apply' || typeof batch !== 'string') return null;
    if (events.some((e) => e.type === 'oc-revert' && e.metadata?.revertOf === batch)) return 'undone';
    if (events.some((e) => e.ts > event.ts && TUNING_TYPES.has(e.type))) return 'replaced';
    return 'undoable';
  };

  const formatEventTime = (ts: number) => {
    // Avant le premier releve de l'heure : la date seule, sans « il y a ».
    if (now === null) return new Date(ts).toLocaleString();
    const diffMs = now - ts;
    if (diffMs < 60_000) return t('à l’instant', 'just now');
    if (diffMs < 3_600_000) return t(`il y a ${Math.floor(diffMs / 60_000)} min`, `${Math.floor(diffMs / 60_000)} min ago`);
    if (diffMs < 86_400_000) return t(`il y a ${Math.floor(diffMs / 3_600_000)} h`, `${Math.floor(diffMs / 3_600_000)} h ago`);
    return new Date(ts).toLocaleString();
  };

  const insightColor = (severity: MaintenanceInsight['severity']) => {
    if (severity === 'critical') return { bg: 'rgba(239,68,68,0.12)', border: 'rgba(239,68,68,0.25)', color: 'var(--danger)' };
    if (severity === 'warning') return { bg: 'rgba(251,146,60,0.12)', border: 'rgba(251,146,60,0.25)', color: 'var(--accent-strong)' };
    return { bg: 'rgba(96,165,250,0.12)', border: 'rgba(96,165,250,0.25)', color: 'var(--info)' };
  };

  // Efficacité : W / (TH/s). 'MHS 1m' est en MH/s. Seulement avec une
  // conso mesurée : powerW ne contient plus d'estimation.
  const hashrateTHs = summary?.['MHS 1m'] ? summary['MHS 1m'] / 1_000_000 : 0;
  const efficiencyJth = isOnline && hashrateTHs > 0 && powerW > 0 ? powerW / hashrateTHs : null;
  // Ce que le mineur produit, rapporte a ce que sa frequence promet.
  const yieldPct = isOnline && hashrateTHs > 0 && expectedNow ? (hashrateTHs / expectedNow) * 100 : null;
  const powerMode = fleetEntry?.powerMode ?? 'mining';
  // Carte NerdQAxe coupee sans qu'on le demande : le firmware se protege d'une surchauffe.
  const stoppedByMiner = powerMode === 'mining' && fleetEntry?.shutdown === true;
  const tunable = Boolean(fleetEntry?.capabilities?.includes('frequency') && fleetEntry.capabilities.includes('voltage'));
  const minerEnergy = energy?.miners[id];

  // L'état en une phrase, du plus grave au plus rassurant.
  const powerState = powerMode === 'idle' ? t('En veille', 'Idle') : t('Arrêté', 'Stopped');
  const status: { tone: 'ok' | 'warn' | 'bad'; text: string } = !isOnline
    ? (powerMode === 'stopped'
      ? { tone: 'warn', text: t('Arrêté par un créneau programmé : il reprendra seul.', 'Stopped by a schedule: it will resume on its own.') }
      : { tone: 'bad', text: t('Hors ligne : le mineur ne répond plus. Vérifie son alimentation et son câble réseau.', 'Offline: the miner no longer answers. Check its power supply and network cable.') })
    // Veille : puce arretee (pause AxeOS 2.15+), carte coupee (NerdQAxe) ou
    // seulement ralentie. Entre la commande et le poll suivant, il mine encore.
    : powerMode !== 'mining'
      ? { tone: 'warn', text: fleetEntry?.miningPaused
        ? t(`${powerState} : puce arrêtée, il ne mine pas (créneau, Tempo ou commande).`, `${powerState}: chip stopped, it is not mining (schedule, Tempo or command).`)
        : fleetEntry?.shutdown
          ? t(`${powerState} : carte coupée, il ne mine pas (créneau, Tempo ou commande). Il redémarrera pour reprendre.`, `${powerState}: board powered down, it is not mining (schedule, Tempo or command). It will restart to resume.`)
          : fleetEntry?.miningPaused === false || fleetEntry?.shutdown === false
            ? t(`${powerState} : arrêt demandé, il mine encore quelques secondes.`, `${powerState}: stop requested, it is still mining for a few seconds.`)
            : t(`${powerState} : ralenti au minimum de sa puce, il mine encore un peu. Ce firmware ne sait pas arrêter sa puce.`, `${powerState}: slowed to its chip minimum, it still mines a little. This firmware cannot stop its chip.`) }
      : stoppedByMiner
        ? { tone: 'bad', text: t('Arrêté par le mineur lui-même : sa carte est coupée, sans doute après une surchauffe. Vérifie la ventilation, puis redémarre-le.', 'Stopped by the miner itself: its board is powered down, probably after overheating. Check the airflow, then restart it.') }
      : fleetEntry?.miningPaused
        ? { tone: 'warn', text: t('En pause depuis le mineur lui-même : sa puce est arrêtée.', 'Paused from the miner itself: its chip is stopped.') }
      // Même échelle que l'icône de cette fiche et le reste de l'appli : à
      // 80 / 90 °C, un mineur « critique » au tableau de bord tournait ici
      // « normalement ».
      : tempAvg >= TEMP_CRIT_C
        ? { tone: 'bad', text: t(`Il chauffe trop (${tempAvg.toFixed(0)} °C) : vérifie la ventilation et la poussière, ou baisse son palier dans Overclock.`, `It is running too hot (${tempAvg.toFixed(0)} °C): check airflow and dust, or lower its tier in Overclock.`) }
        : tempAvg >= TEMP_WARN_C
          ? { tone: 'warn', text: t(`Un peu chaud (${tempAvg.toFixed(0)} °C), mais il tourne. À surveiller.`, `A bit warm (${tempAvg.toFixed(0)} °C), but running. Keep an eye on it.`) }
          : shares.pct !== null && shares.pct >= REJECT_ALERT_PCT
            ? { tone: 'warn', text: t(`Beaucoup de partages refusés par le pool (${rejectLabel}) : la connexion au pool est peut-être instable.`, `Many shares refused by the pool (${rejectLabel}): the pool connection may be unstable.`) }
            : yieldPct !== null && yieldPct < 85
              ? { tone: 'warn', text: t(`Il produit ${yieldPct.toFixed(0)} % de ce que sa fréquence promet : refroidissement, alimentation ou réglage trop poussé.`, `It delivers ${yieldPct.toFixed(0)}% of what its frequency promises: cooling, power supply or tuning pushed too far.`) }
              : { tone: 'ok', text: elapsed > 0 ? t(`Tourne normalement depuis ${fmtUptime(elapsed)}.`, `Running normally for ${fmtUptime(elapsed)}.`) : t('Tourne normalement.', 'Running normally.') };

  const tempTone = tempLevel(tempAvg);
  const uptime = fleetEntry?.stats?.uptimeRatio;
  const health = fleetEntry?.stats?.healthScore;

  return (
    <>
      <Head><title>{`${miner?.name || id || ''} | FindMyMiners`}</title></Head>
      <div className="space-y-6">
        <Link href="/dashboard" className="focus-ring inline-flex items-center gap-1.5 text-[12.5px] text-slate-500 hover:text-slate-200 transition-colors w-fit">
          <ArrowLeft className="w-3.5 h-3.5" /> {t('Tableau de bord', 'Dashboard')}
        </Link>

        {/* En-tête : qui est ce mineur, comment il va, et les deux actions courantes. */}
        <section className="nova-glass p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className={`inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full text-[11.5px] font-semibold border ${
                  !isOnline || stoppedByMiner ? 'bg-rose-400/10 border-rose-400/25 text-rose-400'
                    : powerMode !== 'mining' || fleetEntry?.miningPaused ? 'bg-slate-400/10 border-slate-400/25 text-slate-300'
                      : 'bg-emerald-400/10 border-emerald-400/25 text-emerald-400'
                }`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${!isOnline || stoppedByMiner ? 'bg-rose-400' : powerMode !== 'mining' || fleetEntry?.miningPaused ? 'bg-slate-400' : 'bg-emerald-400'}`} />
                  {!isOnline ? t('Hors ligne', 'Offline')
                    : powerMode === 'idle' ? t('En veille', 'Idle')
                      : powerMode === 'stopped' ? t('Arrêté', 'Stopped')
                        : stoppedByMiner ? t('Arrêté par le mineur', 'Stopped by the miner')
                          : fleetEntry?.miningPaused ? t('En pause', 'Paused') : t('En ligne', 'Online')}
                </span>
                <h2 className="text-[22px] font-semibold tracking-tight text-slate-100 truncate">{miner?.name || id}</h2>
                {(miner?.group || fleetEntry?.group) && (
                  <span className="inline-flex items-center h-6 px-2.5 rounded-full text-[11.5px] border border-white/10 text-slate-300">{miner?.group || fleetEntry?.group}</span>
                )}
                <FirmwareBadge status={firmwareStatuses[id]} onClick={() => setFirmwareOpen(true)} />
                {/* La monnaie minée, avec son vrai logo, d'après le pool actif. */}
                {isOnline && activePoolUrl && activeCoin !== 'other' && (
                  <span className="inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full text-[11.5px] border border-white/10 text-slate-300" title={activePoolUrl}>
                    <CoinLogo coin={activeCoin} size={14} />
                    {t(...COIN_NAMES[activeCoin])}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => { setTab('settings'); requestAnimationFrame(() => nameInputRef.current?.focus()); }}
                  className="focus-ring inline-flex items-center gap-1 text-[12px] text-slate-500 hover:text-slate-200 transition-colors"
                  title={t('Changer son nom ou son groupe', 'Change its name or group')}
                >
                  <Pencil className="w-3.5 h-3.5" /> {t('Renommer', 'Rename')}
                </button>
              </div>
              <div className="mt-1 text-[12.5px] text-slate-500">
                {data?.model || miner?.model || t('Modèle inconnu', 'Unknown model')}
                {miner?.ip && <> · <span className="font-mono">{miner.ip}</span></>}
                {hardware?.MAC && <> · <span className="font-mono">{hardware.MAC}</span></>}
                {data?.firmware && data.firmware !== 'demo' && <> · {data.firmware}</>}
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {miner?.ip && (
                <a href={`http://${miner.ip}`} target="_blank" rel="noopener noreferrer" className="btn-secondary focus-ring" title={t('Ouvrir la page de réglages du mineur lui-même', 'Open the miner’s own settings page')}>
                  <ExternalLink className="w-4 h-4" /> {t('Interface web', 'Web interface')}
                </a>
              )}
              <FirmwareUpdateButton ota={firmwareOta} status={firmwareStatuses[id]} onOpen={() => setFirmwareOpen(true)} />
              <button
                type="button"
                onClick={() => void restart()}
                disabled={actionLoading || !isOnline}
                className={`btn-secondary focus-ring ${restartConfirm ? '!border-btc-500/50 !text-btc-400' : ''}`}
                title={t('Le mineur s’arrête une minute environ, puis reprend seul', 'The miner stops for about a minute, then resumes on its own')}
              >
                <RefreshCw className={`w-4 h-4 ${actionLoading ? 'animate-spin' : ''}`} />
                {actionLoading ? t('Redémarrage…', 'Rebooting…') : restartConfirm ? t('Confirmer ?', 'Confirm?') : t('Redémarrer', 'Reboot')}
              </button>
              <div className="relative">
                <button
                  type="button"
                  onClick={(event) => {
                    setMenuAlign(event.currentTarget.getBoundingClientRect().right < 248 ? 'left' : 'right');
                    setMenuOpen((o) => !o);
                    setRemoveConfirm(false);
                  }}
                  aria-label={t('Plus d’actions', 'More actions')}
                  aria-expanded={menuOpen}
                  className="btn-secondary focus-ring !px-2.5"
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>
                {menuOpen && (
                  <>
                    <div onClick={() => setMenuOpen(false)} className="fixed inset-0 z-40" />
                    <div className={`pop-in absolute ${menuAlign === 'left' ? 'left-0' : 'right-0'} top-12 z-50 min-w-[230px] rounded-md border border-white/10 bg-[var(--background-elevated)] p-1.5 shadow-2xl`}>
                      <button
                        type="button"
                        onClick={() => (removeConfirm ? void removeMiner() : setRemoveConfirm(true))}
                        disabled={removing}
                        className="focus-ring w-full text-left px-3 py-2 rounded text-[13px] text-rose-400 hover:bg-rose-400/10 transition-colors disabled:opacity-50"
                      >
                        {removing
                          ? t('Retrait…', 'Removing…')
                          : removeConfirm
                            ? t('Sûr ? Cliquer pour retirer', 'Sure? Click to remove')
                            : t('Retirer de la flotte', 'Remove from fleet')}
                      </button>
                      <p className="px-3 pb-1.5 text-[11.5px] text-slate-500 leading-snug">
                        {t('Le mineur continue de miner ; il n’est simplement plus suivi ici.', 'The miner keeps mining; it is just no longer tracked here.')}
                      </p>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* État en une phrase : ce qu'on cherche en ouvrant la fiche. */}
          <p className={`mt-4 flex items-start gap-2 text-[14px] leading-relaxed ${
            status.tone === 'bad' ? 'text-rose-300' : status.tone === 'warn' ? 'text-amber-300' : 'text-slate-300'
          }`}>
            <span className={`mt-2 w-1.5 h-1.5 shrink-0 rounded-full ${
              status.tone === 'bad' ? 'bg-rose-400' : status.tone === 'warn' ? 'bg-amber-400' : 'bg-emerald-400'
            }`} />
            {status.text}
          </p>
        </section>

        {/* Chiffres clés : le hashrate en grand, quatre repères autour. */}
        <div className="@container">
          <section className="grid grid-cols-1 @md:grid-cols-2 @4xl:grid-cols-4 @6xl:grid-cols-[1.4fr_repeat(4,minmax(0,1fr))] gap-4 stagger" aria-label={t('Indicateurs du mineur', 'Miner figures')}>
            <div className="kpi-card kpi-hero nova-glass p-5 flex flex-col @md:col-span-2 @4xl:col-span-4 @6xl:col-span-1">
              <div className="kicker">
                Hashrate
                <Hint>{t('Sa puissance de calcul. Les partages sont les preuves de travail qu’il envoie au pool ; quelques rejets sont normaux, au-delà de 5 % quelque chose cloche.', 'Its computing power. Shares are the proofs of work it sends to the pool; a few rejects are normal, above 5% something is off.')}</Hint>
              </div>
              <div className="num-hero mt-4 flex items-baseline gap-1.5">
                {isOnline && hrParts ? <>{hrParts[0]}<span className="num-hero-unit">{hrParts[1]}</span></> : '—'}
              </div>
              {yieldPct !== null && expectedNow !== null && (
                <div className={`mt-2 text-[12px] ${yieldPct < 85 ? 'text-amber-400' : 'text-slate-400'}`}>
                  {t(`${yieldPct.toFixed(0)} % de l’attendu (${fmtHash(expectedNow)})`, `${yieldPct.toFixed(0)}% of expected (${fmtHash(expectedNow)})`)}
                </div>
              )}
              <div className="mt-1 text-[12px] text-slate-500">
                {shares.accepted > 0 ? t(`${shares.accepted} partages acceptés`, `${shares.accepted} shares accepted`) : '—'}
                {shares.refused > 0 && (
                  <span className={sharesTone === 'bad' ? 'text-rose-400' : sharesTone === 'warn' ? 'text-amber-400' : ''}>
                    {' · '}{t(`${shares.rejected} rejeté${shares.rejected > 1 ? 's' : ''} · ${shares.stale} périmé${shares.stale > 1 ? 's' : ''} (${rejectLabel})`, `${shares.rejected} rejected · ${shares.stale} stale (${rejectLabel})`)}
                  </span>
                )}
              </div>
            </div>

            <div className="kpi-card nova-glass p-5 flex flex-col">
              <div className="kicker">{t('Température', 'Temperature')}</div>
              <div className={`num-hero mt-4 flex items-baseline gap-1.5 ${isOnline && tempTone === 'crit' ? 'text-rose-400' : isOnline && tempTone === 'warn' ? 'text-amber-400' : ''}`}>
                {isOnline && tempAvg > 0 ? <>{tempAvg.toFixed(0)}<span className="num-hero-unit">°C</span></> : '—'}
              </div>
              <div className="mt-2 text-[12px] text-slate-400">
                {chipTemps.length
                  ? t(`puces jusqu’à ${Math.max(...chipTemps).toFixed(0)} °C`, `chips up to ${Math.max(...chipTemps).toFixed(0)} °C`)
                  : vrNow !== null
                    ? t(`régulateur ${vrNow.toFixed(0)} °C`, `voltage regulator ${vrNow.toFixed(0)} °C`)
                    : t('moyenne des capteurs', 'sensor average')}
              </div>
            </div>

            <div className="kpi-card nova-glass p-5 flex flex-col">
              <div className="kicker">{t('Consommation', 'Power')}</div>
              <div className="num-hero mt-4 flex items-baseline gap-1.5">
                {isOnline && powerW > 0 ? <>{powerW.toFixed(0)}<span className="num-hero-unit">W</span></> : '—'}
              </div>
              <div className="mt-2 text-[12px] text-slate-400">
                {efficiencyJth !== null ? `${efficiencyJth.toFixed(1)} J/TH` : hardware?.MPO ? `${t('limite', 'limit')} ${hardware.MPO} W` : '—'}
              </div>
            </div>

            <div className="kpi-card nova-glass p-5 flex flex-col">
              <div className="kicker">
                {t('Électricité', 'Electricity')}
                <Hint>{t('Ce que son électricité a réellement coûté, chaque heure comptée à son prix (heures creuses, couleur Tempo), d’après ton tarif dans Réglages.', 'What its electricity actually cost, each hour at its own price (off-peak hours, Tempo colour), based on your tariff in Settings.')}</Hint>
              </div>
              <div className="num-hero mt-4 flex items-baseline gap-1.5">
                {minerEnergy && minerEnergy.month.kwh > 0 ? fmtEur(minerEnergy.today.eur) : '—'}
              </div>
              <div className="mt-2 text-[12px] text-slate-400">
                {minerEnergy && minerEnergy.month.kwh > 0
                  ? t(`aujourd’hui · ${fmtEur(minerEnergy.month.eur)} ce mois (${minerEnergy.month.kwh.toFixed(minerEnergy.month.kwh >= 100 ? 0 : 1)} kWh)`, `today · ${fmtEur(minerEnergy.month.eur)} this month (${minerEnergy.month.kwh.toFixed(minerEnergy.month.kwh >= 100 ? 0 : 1)} kWh)`)
                  : t('pas encore de consommation mesurée', 'no measured consumption yet')}
              </div>
            </div>

            <div className="kpi-card nova-glass p-5 flex flex-col">
              <div className="kicker">{t('Ventilation', 'Fan')}</div>
              <div className="num-hero mt-4 flex items-baseline gap-1.5">
                {isOnline && fanPct > 0 ? <>{fanPct}<span className="num-hero-unit">%</span></> : '—'}
              </div>
              <div className="mt-2 text-[12px] text-slate-400">
                {fanRpm > 0 ? `${fanRpm} rpm · ` : ''}
                {autoMode ? t('automatique', 'automatic') : t('manuelle', 'manual')}
              </div>
            </div>
          </section>
        </div>

        <PageTabs
          layoutId="miner-tabs"
          active={tab}
          onChange={setTab}
          tabs={[
            { id: 'overview', label: t('Vue d’ensemble', 'Overview') },
            { id: 'controls', label: t('Pilotage', 'Controls') },
            { id: 'journal', label: t('Journal', 'Log') },
            { id: 'settings', label: t('Réglages', 'Settings') },
          ]}
        />

        {tab === 'overview' && (
          <div className="space-y-4">
            {/* Barre de lecture : la periode des courbes, la disponibilite et la sante. */}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              <div className="flex items-center gap-2">
                <span className="kicker-sm">{t('Période', 'Period')}</span>
                <div className="flex items-center rounded border border-white/10 overflow-hidden" role="group" aria-label={t('Période des courbes', 'Chart period')}>
                  {RANGES.map((option) => (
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
              {uptime != null && (
                <span className="text-[12px] text-slate-400">
                  {t('Disponible', 'Available')} <span className={`font-mono font-semibold ${uptime >= 0.95 ? 'text-slate-100' : 'text-amber-400'}`}>{(uptime * 100).toFixed(1)} %</span> {t('sur 24 h', 'over 24 h')}
                </span>
              )}
              {health != null && health > 0 && (
                <span className="inline-flex items-center gap-1 text-[12px] text-slate-400">
                  {t('Santé', 'Health')} <span className={`font-mono font-semibold ${health >= 80 ? 'text-slate-100' : health >= 60 ? 'text-amber-400' : 'text-rose-400'}`}>{health}/100</span>
                  <Hint>{t('Disponibilité, régularité du hashrate, température, rejets et erreurs matérielles sur 24 h, en une note.', 'Uptime, hashrate stability, temperature, rejects and hardware errors over 24 h, in one score.')}</Hint>
                </span>
              )}
            </div>

            <MinerCharts
              history={history}
              stale={historyStale}
              curves={curves}
              markers={markers}
              range={range}
              energy={minerEnergy}
              tunable={tunable}
            />

            <ChipPanel minerId={id} report={fleetEntry?.chips} online={isOnline && Boolean(fleetEntry?.online)} />
          </div>
        )}

        {tab === 'controls' && (
          <div style={cardStyle}>
            <h3 className="text-[15px] font-semibold text-slate-100">{t('Réglages rapides', 'Quick controls')}</h3>
            <p className="mt-1 text-[12.5px] text-slate-500">
              {isOnline && data?.source === 'cgminer'
                ? t('Appliqués tout de suite sur la machine. Pour la fréquence et la tension, passe par Overclock.', 'Applied to the machine right away. For frequency and voltage, use Overclock.')
                : isOnline
                  ? t('Ce mineur se règle depuis la page Overclock (fréquence, tension) ou sa propre interface web.', 'This miner is tuned from the Overclock page (frequency, voltage) or its own web interface.')
                  : t('Disponibles dès que le mineur sera de nouveau en ligne.', 'Available as soon as the miner is back online.')}
            </p>

            {/* Fréquence et tension : se règlent (et s'annulent) depuis Overclock. */}
            {tunable && (
              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-white/10 bg-white/[0.02] px-4 py-3 text-[13px] text-slate-300">
                <span>
                  {t('Réglage actuel', 'Current tuning')} :{' '}
                  <span className="font-mono text-slate-100">
                    {fleetEntry?.frequencyMHz ? `${fleetEntry.frequencyMHz} MHz` : '—'} / {fleetEntry?.coreVoltageMV ? `${fleetEntry.coreVoltageMV} mV` : '—'}
                  </span>
                </span>
                <Link href="/overclock" className="focus-ring ml-auto text-[12.5px] text-btc-400 hover:text-white transition-colors">
                  {t('Régler dans Overclock', 'Tune in Overclock')} →
                </Link>
              </div>
            )}

            {/* Fan Control */}
            {isOnline && data?.source === 'cgminer' && (
              <div style={{ borderTop: '1px solid var(--hairline)', marginTop: 18, paddingTop: 16 }}>
                <div style={{ ...labelStyle, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
                  {t('Contrôle ventilation', 'Fan control')}
                  {fanLoading && (
                    <div style={{ width: 14, height: 14, borderRadius: '50%', border: '2px solid var(--hairline)', borderTopColor: 'var(--accent)', animation: 'spin 0.8s linear infinite' }} />
                  )}
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {(['low', 'medium', 'high'] as const).map((preset) => {
                    const active = !autoMode && fanMode === preset;
                    const colors = {
                      low: { bg: 'rgba(59,130,246,0.1)', border: 'rgba(59,130,246,0.35)', text: 'var(--info)' },
                      medium: { bg: 'rgba(251,146,60,0.1)', border: 'rgba(251,146,60,0.35)', text: 'var(--accent-strong)' },
                      high: { bg: 'rgba(239,68,68,0.1)', border: 'rgba(239,68,68,0.35)', text: 'var(--danger)' },
                    };
                    const c = colors[preset];
                    return (
                      <button key={preset} onClick={() => setFanPreset(preset)} disabled={fanLoading}
                        style={{
                          flex: 1, padding: '12px 0', borderRadius: 10, cursor: fanLoading ? 'not-allowed' : 'pointer',
                          display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5,
                          fontSize: 13, fontWeight: 600, transition: 'all 0.15s',
                          background: active ? c.bg : 'var(--background-elevated)',
                          border: `1px solid ${active ? c.border : 'var(--hairline)'}`,
                          color: active ? c.text : 'var(--muted)',
                          opacity: fanLoading ? 0.6 : 1,
                        }}>
                        <Fan size={17} strokeWidth={1.75} color={active ? c.text : 'var(--muted-2)'} />
                        <div>{FAN_LABELS[preset]}</div>
                        <div style={{ fontSize: 11, fontWeight: 500, color: active ? c.text : 'var(--muted-3)', opacity: active ? 0.8 : 1 }}>
                          {FAN_PRESETS[preset]}%
                        </div>
                      </button>
                    );
                  })}
                </div>
                {fanFeedback && (
                  <div style={{
                    marginTop: 8, fontSize: 12, padding: '6px 10px', borderRadius: 6,
                    background: /^(Erreur|Error)/.test(fanFeedback) ? 'rgba(239,68,68,0.1)' : 'rgba(34,197,94,0.1)',
                    color: /^(Erreur|Error)/.test(fanFeedback) ? 'var(--danger)' : 'var(--success)',
                    border: `1px solid ${/^(Erreur|Error)/.test(fanFeedback) ? 'rgba(239,68,68,0.2)' : 'rgba(34,197,94,0.2)'}`,
                  }}>
                    {fanFeedback}
                  </div>
                )}
              </div>
            )}

            {/* Performance Profile (Hashrate) */}
            {isOnline && data?.source === 'cgminer' && (
              <div style={{ borderTop: '1px solid var(--hairline)', marginTop: 18, paddingTop: 16 }}>
                <div style={{ ...labelStyle, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
                  {t('Profil de performance', 'Performance profile')}
                  {perfLoading && (
                    <div style={{ width: 14, height: 14, borderRadius: '50%', border: '2px solid var(--hairline)', borderTopColor: 'var(--accent)', animation: 'spin 0.8s linear infinite' }} />
                  )}
                  {detectedPerfMode && !perfMode && (
                    <span style={{ fontSize: 11, color: 'var(--muted-3)', fontWeight: 400 }}>
                      {t('Actuel', 'Current')} : {detectedPerfMode === 'low' ? t('Éco', 'Eco') : detectedPerfMode === 'high' ? 'Perf' : 'Normal'}
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {(['low', 'normal', 'high'] as const).map((preset) => {
                    const active = perfMode === preset || (!perfMode && detectedPerfMode === preset);
                    const p = PERF_PRESETS[preset];
                    const colors = {
                      low: { bg: 'rgba(74,222,128,0.1)', border: 'rgba(74,222,128,0.35)', text: 'var(--success)', Icon: Leaf },
                      normal: { bg: 'rgba(251,146,60,0.1)', border: 'rgba(251,146,60,0.35)', text: 'var(--accent-strong)', Icon: Zap },
                      high: { bg: 'rgba(239,68,68,0.1)', border: 'rgba(239,68,68,0.35)', text: 'var(--danger)', Icon: Flame },
                    };
                    const c = colors[preset];
                    return (
                      <button key={preset} onClick={() => setPerformanceProfile(preset)} disabled={perfLoading}
                        style={{
                          flex: 1, padding: '12px 0', borderRadius: 10, cursor: perfLoading ? 'not-allowed' : 'pointer',
                          display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5,
                          fontSize: 13, fontWeight: 600, transition: 'all 0.15s',
                          background: active ? c.bg : 'var(--background-elevated)',
                          border: `1px solid ${active ? c.border : 'var(--hairline)'}`,
                          color: active ? c.text : 'var(--muted)',
                          opacity: perfLoading ? 0.6 : 1,
                        }}>
                        <c.Icon size={17} strokeWidth={1.75} color={active ? c.text : 'var(--muted-2)'} />
                        <div>{p.label}</div>
                        <div style={{ fontSize: 11, fontWeight: 500, marginTop: 1, color: 'var(--muted-3)' }}>
                          {p.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
                {perfFeedback && (
                  <div style={{
                    marginTop: 8, fontSize: 12, padding: '6px 10px', borderRadius: 6,
                    background: /^(Erreur|Error)/.test(perfFeedback) ? 'rgba(239,68,68,0.1)' : 'rgba(34,197,94,0.1)',
                    color: /^(Erreur|Error)/.test(perfFeedback) ? 'var(--danger)' : 'var(--success)',
                    border: `1px solid ${/^(Erreur|Error)/.test(perfFeedback) ? 'rgba(239,68,68,0.2)' : 'rgba(34,197,94,0.2)'}`,
                  }}>
                    {perfFeedback}
                  </div>
                )}
              </div>
            )}

            {/* Auto Mode */}
            {isOnline && data?.source === 'cgminer' && (
              <div style={{ borderTop: '1px solid var(--hairline)', marginTop: 18, paddingTop: 16 }}>
                <div style={{ ...labelStyle, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
                  {t('Mode auto', 'Auto mode')}
                  {autoLoading && (
                    <div style={{ width: 14, height: 14, borderRadius: '50%', border: '2px solid var(--hairline)', borderTopColor: 'var(--accent)', animation: 'spin 0.8s linear infinite' }} />
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <button onClick={toggleAutoMode} disabled={autoLoading}
                    style={{
                      flex: 1, padding: '12px 16px', borderRadius: 8, cursor: autoLoading ? 'not-allowed' : 'pointer',
                      fontSize: 13, fontWeight: 600, transition: 'all 0.15s',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10,
                      background: autoMode ? 'rgba(168,85,247,0.12)' : 'var(--background)',
                      border: `1.5px solid ${autoMode ? 'rgba(168,85,247,0.3)' : 'var(--hairline)'}`,
                      color: autoMode ? 'var(--copper)' : 'var(--muted-2)',
                      opacity: autoLoading ? 0.6 : 1,
                    }}>
                    <Sparkles size={18} strokeWidth={1.75} color={autoMode ? 'var(--copper)' : 'var(--muted-2)'} />
                    <div style={{ textAlign: 'left' }}>
                      <div>{autoMode ? t('Auto activé', 'Auto on') : t('Activer Auto', 'Enable Auto')}</div>
                      <div style={{ fontSize: 11, fontWeight: 400, color: 'var(--muted-3)', marginTop: 1 }}>
                        {t('Ventilation auto + cible 75°C', 'Auto fan + 75°C target')}
                      </div>
                    </div>
                    <div style={{
                      marginLeft: 'auto', width: 36, height: 20, borderRadius: 10,
                      background: autoMode ? '#a855f7' : 'var(--hairline)',
                      position: 'relative', transition: 'background 0.2s',
                    }}>
                      <div style={{
                        width: 16, height: 16, borderRadius: '50%', background: 'var(--text-strong)',
                        position: 'absolute', top: 2, transition: 'left 0.2s',
                        left: autoMode ? 18 : 2,
                      }} />
                    </div>
                  </button>
                </div>
                {autoFeedback && (
                  <div style={{
                    marginTop: 8, fontSize: 12, padding: '6px 10px', borderRadius: 6,
                    background: /^(Erreur|Error)/.test(autoFeedback) ? 'rgba(239,68,68,0.1)' : 'rgba(168,85,247,0.1)',
                    color: /^(Erreur|Error)/.test(autoFeedback) ? 'var(--danger)' : 'var(--copper)',
                    border: `1px solid ${/^(Erreur|Error)/.test(autoFeedback) ? 'rgba(239,68,68,0.2)' : 'rgba(168,85,247,0.2)'}`,
                  }}>
                    {autoFeedback}
                  </div>
                )}
              </div>
            )}

            {/* ASIC chip temps */}
            {chipTemps.length > 0 && (
              <div style={{ borderTop: '1px solid var(--hairline)', marginTop: 18, paddingTop: 16 }}>
                <div style={{ ...labelStyle, marginBottom: 10 }}>{t(`Températures des puces (${chipTemps.length} puces)`, `Chip temperatures (${chipTemps.length} chips)`)}</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                  {chipTemps.map((chip, i) => (
                    <span key={i} style={{
                      fontSize: 12.5, fontWeight: 500,
                      color: chip > 94 ? 'var(--danger)' : chip > 88 ? 'var(--accent-strong)' : 'var(--muted-2)',
                    }}>
                      {chip}°
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div style={{ borderTop: '1px solid var(--hairline)', marginTop: 18, paddingTop: 16 }}>
              <div style={{ ...labelStyle, marginBottom: 10 }}>{t('Diagnostic maintenance', 'Maintenance diagnostics')}</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {(data?.maintenanceInsights || []).map((insight) => {
                  const colors = insightColor(insight.severity);
                  return (
                    <div key={insight.id} style={{
                      padding: '12px 14px',
                      borderRadius: 10,
                      background: colors.bg,
                      border: `1px solid ${colors.border}`,
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
                        <span style={{ fontSize: 12.5, fontWeight: 600, color: colors.color }}>{insight.title}</span>
                        <span style={{ fontSize: 11, color: 'var(--muted-3)', textTransform: 'uppercase' }}>
                          {insight.severity === 'critical' ? t('Critique', 'Critical') : insight.severity === 'warning' ? t('À surveiller', 'Warning') : t('Info', 'Info')}
                        </span>
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--foreground)', lineHeight: 1.45 }}>{insight.message}</div>
                    </div>
                  );
                })}
                {!data?.maintenanceInsights?.length && (
                  <div style={{ fontSize: 12.5, color: 'var(--muted-3)' }}>{t('Aucun diagnostic de maintenance pour l’instant.', 'No maintenance diagnostics yet.')}</div>
                )}
              </div>
            </div>

            <div style={{ borderTop: '1px solid var(--hairline)', marginTop: 18, paddingTop: 16 }}>
              <div style={{ ...labelStyle, marginBottom: 10 }}>{t('Records de difficulté', 'Difficulty records')}</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12, marginBottom: 12 }}>
                <div style={{ background: 'var(--background-elevated)', border: '1px solid var(--hairline)', borderRadius: 10, padding: '12px 14px' }}>
                  <div style={{ fontSize: 11.5, color: 'var(--muted-2)', marginBottom: 4 }}>{t('Meilleur diff du mineur', 'Miner best diff')}</div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--gold)', textShadow: '0 0 10px rgba(245, 158, 11, 0.45)' }}>{fmtDiff(data?.diffRecords?.minerRecord?.bestDiff)}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--muted-3)', marginTop: 4 }}>{data?.diffRecords?.minerRecord?.bestDiffAccountKey || t('Aucun compte', 'No account')}</div>
                </div>
                <div style={{ background: 'var(--background-elevated)', border: '1px solid var(--hairline)', borderRadius: 10, padding: '12px 14px' }}>
                  <div style={{ fontSize: 11.5, color: 'var(--muted-2)', marginBottom: 4 }}>{t('Dernier diff du mineur', 'Miner last diff')}</div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-strong)' }}>{fmtDiff(data?.diffRecords?.minerRecord?.lastDiff)}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--muted-3)', marginTop: 4 }}>{fmtWhen(data?.diffRecords?.minerRecord?.lastDiffAt)}</div>
                </div>
                <div style={{ background: 'var(--background-elevated)', border: '1px solid var(--hairline)', borderRadius: 10, padding: '12px 14px' }}>
                  <div style={{ fontSize: 11.5, color: 'var(--muted-2)', marginBottom: 4 }}>{t('Meilleur diff de la flotte', 'Fleet best diff')}</div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--gold)', textShadow: '0 0 10px rgba(245, 158, 11, 0.45)' }}>{fmtDiff(data?.diffRecords?.globalRecord?.bestDiff)}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--muted-3)', marginTop: 4 }}>{data?.diffRecords?.globalRecord?.bestDiffMinerName || t('Aucun record flotte', 'No fleet record')}</div>
                </div>
              </div>

              {data?.diffRecords?.accountRecords?.length ? (
                <div style={{ border: '1px solid var(--hairline)', borderRadius: 10, overflow: 'hidden' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr 1fr 0.8fr', gap: 12, padding: '10px 14px', background: 'var(--background-elevated)', color: 'var(--muted-2)', fontSize: 11.5, fontWeight: 600 }}>
                    <div>{t('Compte / Adresse', 'Account / Address')}</div>
                    <div>{t('Meilleur diff', 'Best diff')}</div>
                    <div>{t('Dernier diff', 'Last diff')}</div>
                    <div>Pool</div>
                  </div>
                  {data.diffRecords.accountRecords.map((record) => (
                    <div key={`${record.accountKey}-${record.updatedAt}`} style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr 1fr 0.8fr', gap: 12, padding: '12px 14px', borderTop: '1px solid var(--hairline)', background: 'var(--background-elevated)' }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, color: 'var(--text-strong)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{record.accountKey}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--muted-3)', marginTop: 3 }}>{fmtWhen(record.updatedAt)}</div>
                      </div>
                      <div>
                        <div style={{ fontSize: 13, color: 'var(--gold)', fontWeight: 600 }}>{fmtDiff(record.bestDiff)}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--muted-3)', marginTop: 3 }}>{fmtWhen(record.bestDiffAt)}</div>
                      </div>
                      <div>
                        <div style={{ fontSize: 13, color: 'var(--text-strong)', fontWeight: 600 }}>{fmtDiff(record.lastDiff)}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--muted-3)', marginTop: 3 }}>A:{fmtDiff(record.diffAccepted)} R:{fmtDiff(record.diffRejected)}</div>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--muted-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {record.poolUrl || record.source || '—'}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 12.5, color: 'var(--muted-3)' }}>{t('Aucun record de diff enregistré pour ce mineur.', 'No diff record saved for this miner.')}</div>
              )}
            </div>
          </div>
        )}

        {tab === 'controls' && (
          /* Advanced stats */
          <div style={{ border: '1px solid var(--hairline)', borderRadius: 10, overflow: 'hidden' }}>
            <button
              onClick={() => setAdvancedOpen((v) => !v)}
              style={{
                width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '14px 22px', background: 'var(--surface-raised)', border: 'none', cursor: 'pointer',
                color: 'var(--muted-2)', fontSize: 14,
              }}
            >
              <span>{t('Stats avancées', 'Advanced stats')}</span>
              {advancedOpen ? <ChevronUp style={{ width: 16, height: 16 }} /> : <ChevronDown style={{ width: 16, height: 16 }} />}
            </button>
            {advancedOpen && (
              <div style={{ padding: '14px 22px', background: 'var(--surface-raised)', borderTop: '1px solid var(--hairline)' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px 32px' }}>
                  {[
                    ['Pool URL', activePool?.URL || '—'],
                    [t('Statut du pool', 'Pool status'), activePool?.Status || '—'],
                    [t('Stratum actif', 'Stratum active'), activePool?.['Stratum Active'] ? t('Oui', 'Yes') : t('Non', 'No')],
                    [t('Diff du dernier share', 'Last share diff'), activePool?.['Last Share Difficulty']?.toLocaleString() || '—'],
                    [t('Meilleur share', 'Best share'), summary?.['Best Share']?.toLocaleString() || '—'],
                    [t('Erreurs matérielles', 'Hardware errors'), summary?.['Hardware Errors']?.toString() || '0'],
                    [t('Difficulté acceptée', 'Difficulty accepted'), summary?.['Difficulty Accepted']?.toFixed(0) || '—'],
                    [t('Difficulté rejetée', 'Difficulty rejected'), summary?.['Difficulty Rejected']?.toFixed(0) || '—'],
                    [t('Partages rejetés', 'Rejected shares'), String(shares.rejected)],
                    [t('Partages périmés (stale)', 'Stale shares'), String(shares.stale)],
                    ['Firmware', data?.firmware || '—'],
                    ['Description', data?.description || '—'],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <div style={labelStyle}>{label}</div>
                      <div style={{ ...valueStyle, fontSize: 13.5, wordBreak: 'break-all' }}>{value}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'journal' && (
          <section className="nova-glass p-5">
            <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
              <div>
                <div className="kicker">{t('Journal', 'Log')}</div>
                <h2 className="panel-title">{t('Ce qui lui est arrivé', 'What happened to it')}</h2>
                <p className="mt-1 text-[12.5px] text-slate-500">{t('Alertes, réglages, redémarrages et maintenance automatique. Un réglage d’overclock s’annule d’ici tant qu’aucun autre n’est passé depuis.', 'Alerts, tunings, reboots and automatic maintenance. An overclock tuning can be undone from here as long as no other one came after it.')}</p>
              </div>
              <span className="text-[12px] text-slate-500">{t(`${journal.length} événements`, `${journal.length} events`)}</span>
            </div>

            {eventsLoading && events.length === 0 ? (
              <div className="flex justify-center py-8">
                <RefreshCw className="w-5 h-5 animate-spin text-slate-500" />
              </div>
            ) : journal.length === 0 ? (
              <div className="text-center py-10 text-[13px] text-slate-500">{t('Aucun événement enregistré pour ce mineur.', 'No event recorded for this miner.')}</div>
            ) : (
              <ol className="divide-y divide-white/[0.06]">
                {journal.map((entry, index) => {
                  const { event } = entry;
                  const colors = eventColor(event.severity);
                  const undo = undoStateOf(event);
                  const batch = event.metadata?.batch;
                  const sinceDay = new Date(entry.since).toDateString() !== new Date(event.ts).toDateString();
                  return (
                    <li key={`${event.ts}-${event.type}-${index}`} className="flex items-start gap-3 py-3">
                      <span className="mt-1.5 w-2 h-2 shrink-0 rounded-full" style={{ background: colors.color }} aria-hidden="true" />
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 mb-0.5">
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full border" style={{ background: colors.bg, borderColor: colors.border, color: colors.color }}>
                            {eventLabel(event)}
                          </span>
                          <span className="text-[11.5px] text-slate-500" title={new Date(event.ts).toLocaleString()}>{formatEventTime(event.ts)}</span>
                        </div>
                        <div className="text-[13.5px] text-slate-200 leading-snug break-words">{describeEntry(entry)}</div>
                        {entry.reminders > 0 && (
                          <div className="mt-0.5 text-[11.5px] text-slate-500">
                            {t(
                              `Signalé ${sinceDay ? 'le' : 'à'} ${clockLabel(entry.since, lang, sinceDay)}, puis rappelé ${entry.reminders} fois`,
                              `Reported ${sinceDay ? 'on' : 'at'} ${clockLabel(entry.since, lang, sinceDay)}, then reminded ${entry.reminders} time${entry.reminders > 1 ? 's' : ''}`,
                            )}
                          </div>
                        )}
                      </div>
                      {undo === 'undoable' && typeof batch === 'string' && (
                        <UndoTuningButton
                          batch={batch}
                          minerIds={[id]}
                          className="shrink-0 mt-0.5"
                          onDone={() => { setEventsVersion((v) => v + 1); void refetchHistory(); }}
                        />
                      )}
                      {undo === 'undone' && <span className="shrink-0 mt-0.5 text-[12px] text-slate-500">{t('Annulé', 'Undone')}</span>}
                      {undo === 'replaced' && <span className="shrink-0 mt-0.5 text-[12px] text-slate-600">{t('Remplacé depuis', 'Replaced since')}</span>}
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        )}

        {tab === 'settings' && (
          <SettingSection
            icon={Settings2}
            title={t('Réglages du mineur', 'Miner settings')}
            description={t('Le nom affiché partout dans l’application, son groupe (pour filtrer la flotte : garage, bureau…) et le port utilisé pour lui parler (4028 pour la plupart des ASIC).', 'The name shown everywhere in the app, its group (to filter the fleet: garage, office…) and the port used to talk to it (4028 for most ASICs).')}
          >
            <form
              className="grid gap-4"
              onSubmit={(event) => { event.preventDefault(); void saveSettings(); }}
            >
              <label className="grid gap-1.5">
                <span className="text-[12.5px] text-slate-400">{t('Nom', 'Name')}</span>
                <input
                  ref={nameInputRef}
                  value={settingsForm.name}
                  onChange={(e) => setSettingsForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder={t('Nom du mineur', 'Miner name')}
                  maxLength={40}
                  required
                  className="ui-input w-full max-w-sm"
                />
              </label>
              <label className="grid gap-1.5">
                <span className="text-[12.5px] text-slate-400">{t('Groupe', 'Group')}</span>
                <input
                  value={settingsForm.group}
                  onChange={(e) => setSettingsForm((f) => ({ ...f, group: e.target.value }))}
                  placeholder={t('Aucun (par exemple « Garage »)', 'None (for example “Garage”)')}
                  maxLength={32}
                  list="miner-groups"
                  className="ui-input w-full max-w-sm"
                />
                <datalist id="miner-groups">
                  {knownGroups.map((g) => <option key={g} value={g} />)}
                </datalist>
                <span className="text-[11.5px] text-slate-500">
                  {t('Laisse vide pour le sortir de son groupe.', 'Leave empty to remove it from its group.')}
                </span>
              </label>
              <label className="grid gap-1.5">
                <span className="text-[12.5px] text-slate-400">Port</span>
                <input
                  value={settingsForm.port}
                  onChange={(e) => setSettingsForm((f) => ({ ...f, port: e.target.value }))}
                  placeholder="4028"
                  inputMode="numeric"
                  className="ui-input w-full max-w-sm"
                />
              </label>
              <div>
                <button type="submit" disabled={savingSettings} className="btn-primary focus-ring disabled:opacity-50">
                  {savingSettings ? t('Enregistrement…', 'Saving…') : t('Enregistrer', 'Save')}
                </button>
              </div>
            </form>
          </SettingSection>
        )}

        {tab === 'settings' && (
          <FirmwareSection minerId={id} ota={firmwareOta} onOpen={() => setFirmwareOpen(true)} />
        )}
      </div>

      {(firmwareOpen || firmwareFromLink) && (
        <FirmwareUpdateDialog minerId={id} minerName={miner?.name || id} ota={firmwareOta} onClose={closeFirmware} />
      )}
    </>
  );
}

/* ------------------------------------------------------------------ */
/*  Courbes du mineur                                                 */
/* ------------------------------------------------------------------ */

type Curves = FleetHistory['miners'][number];

/** Cadre d'une courbe : squelette au premier chargement, message sans donnees. */
function ChartPanel({
  kicker,
  title,
  unit,
  legend,
  history,
  stale,
  emptyText,
  children,
}: {
  kicker: string;
  title: string;
  unit?: string;
  legend?: Array<{ label: string; lead: boolean }>;
  history: FleetHistory | null;
  stale: boolean;
  emptyText: string;
  children: (history: FleetHistory) => React.ReactNode;
}) {
  const content = history ? children(history) : null;
  return (
    <section className="nova-glass p-5 min-w-0">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2 mb-3">
        <div>
          <div className="kicker">{kicker}</div>
          <h2 className="panel-title">{title}</h2>
        </div>
        {unit && <span className="text-[12px] text-slate-500 pb-0.5">{unit}</span>}
        {legend && content && (
          <div className="ml-auto flex flex-wrap gap-x-4 gap-y-1 pb-0.5 text-[12px] text-slate-400">
            {legend.map((item) => (
              <span key={item.label} className="inline-flex items-center gap-1.5">
                <span className={`w-4 h-0.5 rounded-full ${item.lead ? '' : 'bg-slate-600'}`} style={item.lead ? { background: 'var(--info)' } : undefined} aria-hidden="true" />
                {item.label}
              </span>
            ))}
          </div>
        )}
      </div>
      {!history ? (
        <div className="nova-shimmer rounded bg-white/[0.02]" style={{ height: 210 }} />
      ) : content ? (
        <div className={`transition-opacity ${stale ? 'opacity-50' : ''}`}>{content}</div>
      ) : (
        <div className="flex items-center justify-center text-xs text-slate-500 text-center px-6" style={{ height: 210 }}>{emptyText}</div>
      )}
    </section>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <div className="kicker-sm">{label}</div>
      <div className="num-sub mt-1">{value}</div>
      {sub && <div className="text-[11px] text-slate-500">{sub}</div>}
    </div>
  );
}

function MinerCharts({
  history,
  stale,
  curves,
  markers,
  range,
  energy,
  tunable,
}: {
  history: FleetHistory | null;
  stale: boolean;
  curves: Curves | null;
  markers: ChartMarker[];
  range: HistoryRange;
  energy?: { today: EnergyTotals; month: EnergyTotals };
  tunable: boolean;
}) {
  const t = useT();
  const { lang } = useLang();
  const rangeText = t(RANGES.find((r) => r.id === range)?.fr ?? range, RANGES.find((r) => r.id === range)?.en ?? range);
  const detail = curves?.detail;
  const noData = t('Pas de mesure', 'No data');

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
      {/* Hashrate, et ce que la frequence promet. */}
      <ChartPanel
        kicker={`Hashrate · ${rangeText}`}
        title={t('Ce qu’il produit', 'What it produces')}
        unit="TH/s"
        legend={detail && present(detail.expectedTHs).length
          ? [{ label: t('Mesuré', 'Measured'), lead: true }, { label: t('Attendu (fréquence × cœurs)', 'Expected (frequency × cores)'), lead: false }]
          : undefined}
        history={history}
        stale={stale}
        emptyText={t('Pas encore de mesure sur cette période.', 'No reading over this period yet.')}
      >
        {(h) => {
          if (!curves || !present(curves.hashrate).length) return null;
          const expected = detail?.expectedTHs ?? [];
          const all = [...present(curves.hashrate), ...present(expected)];
          const scale = niceScale(Math.max(...all));
          const last = lastOf(curves.hashrate);
          const mean = meanOf(curves.hashrate);
          const meanExpected = meanOf(expected);
          const measuredHours = (present(curves.hashrate).length * h.bucketMs) / 3_600_000;
          return (
            <>
              <TimeChart
                buckets={h.buckets}
                bucketMs={h.bucketMs}
                series={[
                  ...(present(expected).length ? [{ id: 'expected', values: expected }] : []),
                  { id: 'hashrate', values: curves.hashrate, emphasis: true },
                ]}
                area
                yMax={scale.top}
                yTicks={scale.ticks}
                markers={markers}
                height={210}
                endLabel={last != null ? fmtHash(last) : undefined}
                columnTitle={(i) => {
                  const hr = curves.hashrate[i];
                  const exp = expected[i];
                  return `${bucketLabel(h, i, lang)}\n${hr == null ? noData : `${fmtHash(hr)}${exp ? ` · ${t('attendu', 'expected')} ${fmtHash(exp)}` : ''}`}`;
                }}
                gapLabel={noData}
                ariaLabel={t(`Hashrate sur ${rangeText}`, `Hashrate over ${rangeText}`)}
                lang={lang}
              />
              <div className="grid grid-cols-3 gap-3 mt-3 pt-3 border-t border-white/[0.07]">
                <Stat label={t('Moyenne', 'Average')} value={mean != null ? fmtHash(mean) : '—'} />
                <Stat
                  label={t('Rendement', 'Yield')}
                  value={mean != null && meanExpected ? `${((mean / meanExpected) * 100).toFixed(0)} %` : '—'}
                  sub={meanExpected ? t(`de ${fmtHash(meanExpected)} attendus`, `of ${fmtHash(meanExpected)} expected`) : t('attendu inconnu', 'expected unknown')}
                />
                <Stat label={t('Mesuré', 'Measured')} value={`${measuredHours.toFixed(measuredHours >= 10 ? 0 : 1)} h`} sub={t(`sur ${rangeText}`, `of ${rangeText}`)} />
              </div>
            </>
          );
        }}
      </ChartPanel>

      {/* Temperatures : puce, et regulateur quand le mineur le publie. */}
      <ChartPanel
        kicker={`${t('Chaleur', 'Heat')} · ${rangeText}`}
        title={t('Températures', 'Temperatures')}
        unit="°C"
        legend={detail && present(detail.vrTemp).length
          ? [{ label: t('Puce', 'Chip'), lead: true }, { label: t('Régulateur de tension', 'Voltage regulator'), lead: false }]
          : undefined}
        history={history}
        stale={stale}
        emptyText={t('Pas encore de mesure de température.', 'No temperature reading yet.')}
      >
        {(h) => {
          if (!curves || !present(curves.temp).length) return null;
          const vr = detail?.vrTemp ?? [];
          const all = [...present(curves.temp), ...present(vr)];
          const yMin = Math.min(30, Math.floor((Math.min(...all) - 5) / 10) * 10);
          const yMax = Math.max(TEMP_CRIT_C + 10, Math.ceil((Math.max(...all) + 5) / 10) * 10);
          const ticks = Array.from({ length: (yMax - yMin) / 10 + 1 }, (_, i) => yMin + i * 10);
          const last = lastOf(curves.temp);
          const peak = Math.max(...present(curves.temp));
          const vrPeak = present(vr).length ? Math.max(...present(vr)) : null;
          return (
            <>
              <TimeChart
                buckets={h.buckets}
                bucketMs={h.bucketMs}
                series={[
                  ...(present(vr).length ? [{ id: 'vr', values: vr }] : []),
                  { id: 'temp', values: curves.temp, emphasis: true },
                ]}
                yMin={yMin}
                yMax={yMax}
                yTicks={ticks}
                thresholds={[
                  { value: TEMP_WARN_C, label: t(`${TEMP_WARN_C} °C · attention`, `${TEMP_WARN_C} °C · watch`), tone: 'warning' },
                  { value: TEMP_CRIT_C, label: t(`${TEMP_CRIT_C} °C · critique`, `${TEMP_CRIT_C} °C · critical`), tone: 'danger' },
                ]}
                markers={markers}
                height={210}
                endLabel={last != null ? `${last.toFixed(0)} °C` : undefined}
                columnTitle={(i) => {
                  const temp = curves.temp[i];
                  const reg = vr[i];
                  return `${bucketLabel(h, i, lang)}\n${temp == null ? noData : `${t('puce', 'chip')} ${temp.toFixed(0)} °C${reg ? ` · ${t('régulateur', 'regulator')} ${reg.toFixed(0)} °C` : ''}`}`;
                }}
                gapLabel={noData}
                ariaLabel={t(`Températures sur ${rangeText}`, `Temperatures over ${rangeText}`)}
                lang={lang}
              />
              <div className="grid grid-cols-3 gap-3 mt-3 pt-3 border-t border-white/[0.07]">
                <Stat label={t('Moyenne', 'Average')} value={`${(meanOf(curves.temp) ?? 0).toFixed(0)} °C`} />
                <Stat label={t('Pic', 'Peak')} value={`${peak.toFixed(0)} °C`} sub={tempLevel(peak) === 'ok' ? t('sous le seuil d’attention', 'under the watch threshold') : tempLevel(peak) === 'warn' ? t('à surveiller', 'to watch') : t('critique', 'critical')} />
                <Stat label={t('Régulateur', 'Regulator')} value={vrPeak != null ? `${vrPeak.toFixed(0)} °C` : '—'} sub={vrPeak != null ? t('pic', 'peak') : t('non publié', 'not reported')} />
              </div>
            </>
          );
        }}
      </ChartPanel>

      {/* Consommation et ce qu'elle coute. */}
      <ChartPanel
        kicker={`${t('Énergie', 'Energy')} · ${rangeText}`}
        title={t('Consommation', 'Power draw')}
        unit="W"
        history={history}
        stale={stale}
        emptyText={t('Ce mineur ne publie pas sa consommation.', 'This miner does not report its power draw.')}
      >
        {(h) => {
          if (!curves || !present(curves.power).length) return null;
          const values = present(curves.power);
          const scale = niceScale(Math.max(...values));
          const last = lastOf(curves.power);
          const kwh = values.reduce((sum, w) => sum + w * (h.bucketMs / 3_600_000), 0) / 1000;
          return (
            <>
              <TimeChart
                buckets={h.buckets}
                bucketMs={h.bucketMs}
                series={[{ id: 'power', values: curves.power, emphasis: true }]}
                area
                yMax={scale.top}
                yTicks={scale.ticks}
                markers={markers}
                height={210}
                endLabel={last != null ? `${Math.round(last)} W` : undefined}
                columnTitle={(i) => {
                  const w = curves.power[i];
                  const hr = curves.hashrate[i];
                  return `${bucketLabel(h, i, lang)}\n${w == null ? noData : `${Math.round(w)} W${hr ? ` · ${(w / hr).toFixed(1)} J/TH` : ''}`}`;
                }}
                gapLabel={noData}
                ariaLabel={t(`Consommation sur ${rangeText}`, `Power draw over ${rangeText}`)}
                lang={lang}
              />
              <div className="grid grid-cols-3 gap-3 mt-3 pt-3 border-t border-white/[0.07]">
                <Stat label={t('Moyenne', 'Average')} value={`${Math.round(meanOf(curves.power) ?? 0)} W`} />
                <Stat label={t('Énergie', 'Energy')} value={`${kwh.toFixed(kwh >= 10 ? 1 : 2)} kWh`} sub={t(`sur ${rangeText}`, `over ${rangeText}`)} />
                <Stat
                  label={t('Coût réel', 'Actual cost')}
                  value={energy && energy.month.kwh > 0 ? fmtEur(energy.today.eur) : '—'}
                  sub={energy && energy.month.kwh > 0 ? t(`aujourd’hui · ${fmtEur(energy.month.eur)} ce mois`, `today · ${fmtEur(energy.month.eur)} this month`) : undefined}
                />
              </div>
            </>
          );
        }}
      </ChartPanel>

      {/* Ventilateur. */}
      <ChartPanel
        kicker={`${t('Refroidissement', 'Cooling')} · ${rangeText}`}
        title={t('Ventilateur', 'Fan')}
        unit="rpm"
        history={history}
        stale={stale}
        emptyText={t('Pas encore de mesure du ventilateur : elles s’enregistrent depuis cette version.', 'No fan reading yet: they are recorded since this version.')}
      >
        {(h) => {
          const fan = detail?.fanRpm;
          if (!fan || !present(fan).length) return null;
          const scale = niceScale(Math.max(...present(fan)));
          const last = lastOf(fan);
          return (
            <>
              <TimeChart
                buckets={h.buckets}
                bucketMs={h.bucketMs}
                series={[{ id: 'fan', values: fan, emphasis: true }]}
                yMax={scale.top}
                yTicks={scale.ticks}
                markers={markers}
                height={210}
                endLabel={last != null ? `${Math.round(last)} rpm` : undefined}
                columnTitle={(i) => `${bucketLabel(h, i, lang)}\n${fan[i] == null ? noData : `${Math.round(fan[i] as number)} rpm`}`}
                gapLabel={noData}
                ariaLabel={t(`Vitesse du ventilateur sur ${rangeText}`, `Fan speed over ${rangeText}`)}
                lang={lang}
              />
              <div className="grid grid-cols-3 gap-3 mt-3 pt-3 border-t border-white/[0.07]">
                <Stat label={t('Moyenne', 'Average')} value={`${Math.round(meanOf(fan) ?? 0)} rpm`} />
                <Stat label={t('Minimum', 'Minimum')} value={`${Math.round(Math.min(...present(fan)))} rpm`} />
                <Stat label={t('Maximum', 'Maximum')} value={`${Math.round(Math.max(...present(fan)))} rpm`} />
              </div>
            </>
          );
        }}
      </ChartPanel>

      {/* Frequence (et tension en infobulle) : ce qu'un reglage a change. */}
      {tunable && (
        <ChartPanel
          kicker={`${t('Réglage', 'Tuning')} · ${rangeText}`}
          title={t('Fréquence', 'Frequency')}
          unit="MHz"
          history={history}
          stale={stale}
          emptyText={t('Pas encore de mesure de fréquence : elles s’enregistrent depuis cette version.', 'No frequency reading yet: they are recorded since this version.')}
        >
          {(h) => {
            const freq = detail?.frequencyMHz;
            const volt = detail?.coreVoltageMV ?? [];
            if (!freq || !present(freq).length) return null;
            const values = present(freq);
            const low = Math.min(...values);
            const scale = niceScale(Math.max(...values), Math.max(0, Math.floor((low * 0.8) / 50) * 50));
            const last = lastOf(freq);
            const lastVolt = lastOf(volt);
            return (
              <>
                <TimeChart
                  buckets={h.buckets}
                  bucketMs={h.bucketMs}
                  series={[{ id: 'freq', values: freq, emphasis: true }]}
                  yMin={scale.ticks[0]}
                  yMax={scale.top}
                  yTicks={scale.ticks}
                  markers={markers}
                  height={210}
                  endLabel={last != null ? `${Math.round(last)} MHz` : undefined}
                  columnTitle={(i) => `${bucketLabel(h, i, lang)}\n${freq[i] == null ? noData : `${Math.round(freq[i] as number)} MHz${volt[i] ? ` · ${Math.round(volt[i] as number)} mV` : ''}`}`}
                  gapLabel={noData}
                  ariaLabel={t(`Fréquence sur ${rangeText}`, `Frequency over ${rangeText}`)}
                  lang={lang}
                />
                <div className="grid grid-cols-3 gap-3 mt-3 pt-3 border-t border-white/[0.07]">
                  <Stat label={t('Actuelle', 'Current')} value={last != null ? `${Math.round(last)} MHz` : '—'} sub={lastVolt != null ? `${Math.round(lastVolt)} mV` : undefined} />
                  <Stat label={t('Plus basse', 'Lowest')} value={`${Math.round(low)} MHz`} />
                  <Stat label={t('Réglages', 'Tunings')} value={String(markers.length)} sub={t(`sur ${rangeText}`, `over ${rangeText}`)} />
                </div>
              </>
            );
          }}
        </ChartPanel>
      )}
    </div>
  );
}
