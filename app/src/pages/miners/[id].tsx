import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import Link from 'next/link';
import { MoreHorizontal, ChevronDown, ChevronUp, RefreshCw, Fan, Leaf, Zap, Flame, Sparkles, Search, ArrowLeft, ExternalLink, Settings2 } from 'lucide-react';
import { appCardStyle as baseCardStyle } from '@/lib/styles';
import { fmtHash, formatDiff as fmtDiff } from '@/lib/format';
import { useT } from '@/lib/i18n';
import PageTabs from '@/components/PageTabs';
import { Hint, SettingSection } from '@/components/ui';
import { useToast } from '@/components/ToastProvider';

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
type ConfigMiner = { id: string; name: string; port?: number; ip?: string; model?: string };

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
  miner?: { name?: string; model?: string; ip?: string };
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

function appCardStyle(radius = 24, padding = '20px 22px'): React.CSSProperties {
  return { ...baseCardStyle(radius, padding), marginBottom: 14 };
}

const cardStyle: React.CSSProperties = appCardStyle(26, '20px 22px');
const labelStyle: React.CSSProperties = { fontSize: 12.5, color: 'var(--muted)', marginBottom: 4 };
const valueStyle: React.CSSProperties = { fontSize: 14.5, color: 'var(--foreground)', fontWeight: 500 };

type HistoryPoint = {
  ts: number;
  hashrateTHs: number;
  tempAvg: number;
  tempMax: number;
  powerW: number;
  poolAlive: boolean;
  accepted: number;
  rejected: number;
  stale: number;
  hardwareErrors: number;
};

type HistoryData = {
  points: HistoryPoint[];
  stats: {
    avgHashrate: number;
    avgTemp: number;
    avgPower: number;
    uptimeRatio: number;
    rejectedTotal: number;
    acceptedTotal: number;
    staleTotal: number;
  };
};

type MinerEvent = {
  ts: number;
  type: string;
  category: 'system' | 'action' | 'alert' | 'maintenance';
  severity: 'info' | 'success' | 'warning' | 'critical';
  minerId: string;
  minerName: string;
  message: string;
};

const RANGES = ['1h', '6h', '24h', '7d', '30d'] as const;

function Sparkline({
  data, width = 320, height = 80, color = 'var(--accent)', fillOpacity = 0.1, label, unit, currentValue,
}: {
  data: number[]; width?: number; height?: number; color?: string; fillOpacity?: number;
  label: string; unit: string; currentValue?: string;
}) {
  if (!data.length) return null;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const pad = 2;
  const w = width;
  const h = height;
  const points = data.map((v, i) => {
    const x = (i / Math.max(1, data.length - 1)) * (w - pad * 2) + pad;
    const y = h - pad - ((v - min) / range) * (h - pad * 2);
    return `${x},${y}`;
  });
  const line = points.join(' ');
  const fill = `${points.join(' ')} ${w - pad},${h - pad} ${pad},${h - pad}`;

  return (
    <div style={{ flex: 1, minWidth: 200 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
        <span style={{ fontSize: 12, color: 'var(--muted-2)' }}>{label}</span>
        {currentValue && <span style={{ fontSize: 14, fontWeight: 600, color }}>{currentValue} {unit}</span>}
      </div>
      <svg width="100%" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" style={{ display: 'block' }}>
        <polygon points={fill} fill={color} fillOpacity={fillOpacity} />
        <polyline points={line} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--muted-3)', marginTop: 2 }}>
        <span>Min: {min.toFixed(1)} {unit}</span>
        <span>Max: {max.toFixed(1)} {unit}</span>
      </div>
    </div>
  );
}

function HealthGauge({ score }: { score: number }) {
  const color = score >= 80 ? 'var(--success)' : score >= 60 ? 'var(--accent-strong)' : score >= 40 ? 'var(--gold)' : 'var(--danger)';
  const label = score >= 80 ? 'Excellent' : score >= 60 ? 'Bon' : score >= 40 ? 'Moyen' : 'Faible';
  const circumference = 2 * Math.PI * 40;
  const offset = circumference - (score / 100) * circumference;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
      <svg width="100" height="100" viewBox="0 0 100 100">
        <circle cx="50" cy="50" r="40" fill="none" stroke="var(--hairline)" strokeWidth="6" />
        <circle cx="50" cy="50" r="40" fill="none" stroke={color} strokeWidth="6"
          strokeDasharray={circumference} strokeDashoffset={offset}
          strokeLinecap="round" transform="rotate(-90 50 50)"
          style={{ transition: 'stroke-dashoffset 0.8s ease' }} />
        <text x="50" y="46" textAnchor="middle" fill={color} fontSize="22" fontWeight="700">{score}</text>
        <text x="50" y="62" textAnchor="middle" fill="var(--muted-2)" fontSize="9">{label}</text>
      </svg>
    </div>
  );
}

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

export default function MinerDetailPage() {
  const router = useRouter();
  const t = useT();
  const { id } = router.query;
  const [data, setData] = useState<StatusData | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'status' | 'charts' | 'timeline' | 'settings'>('status');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [restartConfirm, setRestartConfirm] = useState(false);
  const [removeConfirm, setRemoveConfirm] = useState(false);
  const { toast } = useToast();
  const [removing, setRemoving] = useState(false);
  const [settingsForm, setSettingsForm] = useState({ name: '', port: '4028' });
  const [miners, setMiners] = useState<ConfigMiner[]>([]);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [history, setHistory] = useState<HistoryData | null>(null);
  const [historyRange, setHistoryRange] = useState<string>('24h');
  const [historyLoading, setHistoryLoading] = useState(false);
  const [events, setEvents] = useState<MinerEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [fanMode, setFanMode] = useState<'low' | 'medium' | 'high' | null>(null);
  const [fanLoading, setFanLoading] = useState(false);
  const [fanFeedback, setFanFeedback] = useState<string | null>(null);
  const [perfMode, setPerfMode] = useState<'low' | 'normal' | 'high' | null>(null);
  const [perfLoading, setPerfLoading] = useState(false);
  const [perfFeedback, setPerfFeedback] = useState<string | null>(null);
  const [autoMode, setAutoMode] = useState(false);
  const [autoLoading, setAutoLoading] = useState(false);
  const [autoFeedback, setAutoFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    const fetchStatus = async () => {
      try {
        const res = await fetch(`/api/miner/status?minerId=${encodeURIComponent(id as string)}`);
        // Une reponse en erreur termine aussi le chargement : sans ca, un
        // mineur inconnu laissait la page vide indefiniment.
        if (!res.ok) { setLoading(false); return; }
        const json = await res.json();
        setData(json);
        setLoading(false);
      } catch { setLoading(false); }
    };
    const loadConfig = async () => {
      const res = await fetch('/api/miner/config').catch(() => null);
      setConfigLoaded(true);
      if (!res?.ok) return;
      const json = await res.json();
      setMiners(json.miners || []);
      const m = (json.miners || []).find((mn: ConfigMiner) => mn.id === id);
      if (m) setSettingsForm({ name: m.name, port: String(m.port || 4028) });
    };
    fetchStatus();
    loadConfig();
    const t = setInterval(fetchStatus, 6000);
    return () => clearInterval(t);
  }, [id]);

  // Fetch telemetry history for charts
  useEffect(() => {
    if (!id) return;
    setHistoryLoading(true);
    (async () => {
      try {
        const res = await fetch(`/api/miner/history?minerId=${encodeURIComponent(id as string)}&range=${historyRange}`);
        if (!res.ok) return;
        const json = await res.json();
        setHistory(json);
      } catch { /* ignore */ }
      finally { setHistoryLoading(false); }
    })();
  }, [id, historyRange]);

  useEffect(() => {
    if (!id || tab !== 'timeline') return;

    let active = true;
    const loadEvents = async () => {
      setEventsLoading(true);
      try {
        const res = await fetch(`/api/miner/events?minerId=${encodeURIComponent(id as string)}&limit=100`);
        if (!res.ok) return;
        const json = await res.json();
        if (active) {
          setEvents(json.events || []);
        }
      } catch {
        /* ignore */
      } finally {
        if (active) {
          setEventsLoading(false);
        }
      }
    };

    loadEvents();
    const t = setInterval(loadEvents, 15000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [id, tab]);

  const healthScore = useMemo(() => {
    if (!history?.points?.length) return 0;
    const pts = history.points;
    const aliveCount = pts.filter((p) => p.poolAlive).length;
    const uptimeRatio = aliveCount / pts.length;
    const uptimeScore = uptimeRatio * 30;
    const hashrates = pts.map((p) => p.hashrateTHs).filter((h) => h > 0);
    let stabilityScore = 25;
    if (hashrates.length >= 2) {
      const mean = hashrates.reduce((a, b) => a + b, 0) / hashrates.length;
      if (mean > 0) {
        const variance = hashrates.reduce((sum, h) => sum + (h - mean) ** 2, 0) / hashrates.length;
        const cv = Math.sqrt(variance) / mean;
        stabilityScore = Math.max(0, 25 * (1 - cv / 0.5));
      }
    } else if (hashrates.length === 0) stabilityScore = 0;
    const temps = pts.map((p) => p.tempAvg).filter((t) => t > 0);
    let tempScore = 20;
    if (temps.length > 0) {
      const maxT = Math.max(...temps);
      const avgT = temps.reduce((a, b) => a + b, 0) / temps.length;
      if (maxT >= 95) tempScore = 0;
      else if (avgT >= 90) tempScore = 4;
      else if (avgT >= 85) tempScore = 10;
      else if (avgT >= 80) tempScore = 15;
    }
    const totalA = pts.reduce((s, p) => s + p.accepted, 0);
    const totalR = pts.reduce((s, p) => s + p.rejected, 0);
    const totalS = pts.reduce((s, p) => s + p.stale, 0);
    const totalShares = totalA + totalR + totalS;
    let rejectScore = 15;
    if (totalShares > 0) rejectScore = Math.max(0, 15 * (1 - (totalR + totalS) / totalShares / 0.05));
    const totalHw = pts.reduce((s, p) => s + p.hardwareErrors, 0);
    let hwScore = 10;
    if (totalHw > 100) hwScore = 0;
    else if (totalHw > 50) hwScore = 3;
    else if (totalHw > 10) hwScore = 6;
    else if (totalHw > 0) hwScore = 8;
    return Math.round(Math.min(100, Math.max(0, uptimeScore + stabilityScore + tempScore + rejectScore + hwScore)));
  }, [history]);

  const miner = data?.miner || miners.find((m) => m.id === id);
  const summary = data?.summary;
  const hardware = data?.hardware;
  const pools = data?.pools || [];
  const activePool = pools.find((p) => p['Stratum Active']) || pools[0];
  const elapsed = summary?.Elapsed || 0;
  const hrParts = summary?.['MHS 1m'] ? fmtHash(summary['MHS 1m'] / 1_000_000).split(' ') : null;
  const accepted = summary?.Accepted ?? 0;
  const rejected = summary?.Rejected ?? 0;
  const stale = summary?.Stale ?? 0;
  const total = accepted + rejected + stale;
  const rejPct = total ? ((rejected / total) * 100).toFixed(1) : '0.0';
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

  const saveSettings = async () => {
    try {
      const res = await fetch('/api/miner/config');
      if (!res.ok) return;
      const json = await res.json();
      const updated = (json.miners || []).map((m: ConfigMiner) =>
        m.id === id ? { ...m, name: settingsForm.name, port: parseInt(settingsForm.port) || 4028 } : m
      );
      const saveRes = await fetch('/api/miner/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ miners: updated }),
      });
      if (!saveRes.ok) throw new Error('save failed');
      setMiners(updated);
      toast('success', t('Réglages du mineur enregistrés', 'Miner settings saved'));
    } catch {
      toast('error', t('Échec de l’enregistrement', 'Save failed'));
    }
  };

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
    if (event.category === 'alert') return t('Alerte', 'Alert');
    if (event.category === 'maintenance') return t('Maintenance', 'Maintenance');
    if (event.category === 'action') return t('Action', 'Action');
    return t('Système', 'System');
  };

  const formatEventTime = (ts: number) => {
    const diffMs = Date.now() - ts;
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

  // L'état en une phrase, du plus grave au plus rassurant.
  const status: { tone: 'ok' | 'warn' | 'bad'; text: string } = !isOnline
    ? { tone: 'bad', text: t('Hors ligne : le mineur ne répond plus. Vérifie son alimentation et son câble réseau.', 'Offline: the miner no longer answers. Check its power supply and network cable.') }
    : tempAvg >= 90
      ? { tone: 'bad', text: t(`Il chauffe trop (${tempAvg.toFixed(0)} °C) : vérifie la ventilation et la poussière, ou baisse son palier dans Overclock.`, `It is running too hot (${tempAvg.toFixed(0)} °C): check airflow and dust, or lower its tier in Overclock.`) }
      : tempAvg >= 80
        ? { tone: 'warn', text: t(`Un peu chaud (${tempAvg.toFixed(0)} °C), mais il tourne. À surveiller.`, `A bit warm (${tempAvg.toFixed(0)} °C), but running. Keep an eye on it.`) }
        : Number(rejPct) >= 5
          ? { tone: 'warn', text: t(`Beaucoup de partages rejetés (${rejPct} %) : la connexion au pool est peut-être instable.`, `Many rejected shares (${rejPct}%): the pool connection may be unstable.`) }
          : { tone: 'ok', text: elapsed > 0 ? t(`Tourne normalement depuis ${fmtUptime(elapsed)}.`, `Running normally for ${fmtUptime(elapsed)}.`) : t('Tourne normalement.', 'Running normally.') };

  return (
    <>
      <Head><title>{miner?.name || id} | FindMyMiners</title></Head>
      <div className="grid gap-4">
        <Link href="/dashboard" className="focus-ring inline-flex items-center gap-1.5 text-[12.5px] text-slate-500 hover:text-slate-200 transition-colors w-fit">
          <ArrowLeft className="w-3.5 h-3.5" /> {t('Tableau de bord', 'Dashboard')}
        </Link>

        {/* En-tête : qui est ce mineur, comment il va, et les deux actions courantes. */}
        <section className="nova-glass p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className={`inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full text-[11.5px] font-semibold border ${
                  isOnline ? 'bg-emerald-400/10 border-emerald-400/25 text-emerald-400' : 'bg-rose-400/10 border-rose-400/25 text-rose-400'
                }`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${isOnline ? 'bg-emerald-400' : 'bg-rose-400'}`} />
                  {isOnline ? t('En ligne', 'Online') : t('Hors ligne', 'Offline')}
                </span>
                <h2 className="text-[22px] font-semibold tracking-tight text-slate-100 truncate">{miner?.name || String(id)}</h2>
              </div>
              <div className="mt-1 text-[12.5px] text-slate-500">
                {data?.model || miner?.model || t('Modèle inconnu', 'Unknown model')}
                {miner?.ip && <> · <span className="font-mono">{miner.ip}</span></>}
                {hardware?.MAC && <> · <span className="font-mono">{hardware.MAC}</span></>}
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {miner?.ip && (
                <a href={`http://${miner.ip}`} target="_blank" rel="noopener noreferrer" className="btn-secondary focus-ring" title={t('Ouvrir la page de réglages du mineur lui-même', 'Open the miner’s own settings page')}>
                  <ExternalLink className="w-4 h-4" /> {t('Interface web', 'Web interface')}
                </a>
              )}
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
                  onClick={() => { setMenuOpen((o) => !o); setRemoveConfirm(false); }}
                  aria-label={t('Plus d’actions', 'More actions')}
                  aria-expanded={menuOpen}
                  className="btn-secondary focus-ring !px-2.5"
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>
                {menuOpen && (
                  <>
                    <div onClick={() => setMenuOpen(false)} className="fixed inset-0 z-40" />
                    <div className="pop-in absolute right-0 top-12 z-50 min-w-[230px] rounded-md border border-white/10 bg-[var(--background-elevated)] p-1.5 shadow-2xl">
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

          <div className="mt-5 grid grid-cols-2 lg:grid-cols-4 gap-3 stagger">
            <div className="miner-tile">
              <div className="kicker-sm">
                Hashrate
                <Hint>{t('Sa puissance de calcul. Les partages sont les preuves de travail qu’il envoie au pool ; quelques rejets sont normaux, au-delà de 5 % quelque chose cloche.', 'Its computing power. Shares are the proofs of work it sends to the pool; a few rejects are normal, above 5% something is off.')}</Hint>
              </div>
              <div className="miner-tile-value">{hrParts ? <>{hrParts[0]} <span className="miner-tile-unit">{hrParts[1]}</span></> : '—'}</div>
              <div className="miner-tile-sub">
                {accepted > 0 ? t(`${accepted.toLocaleString()} partages acceptés`, `${accepted.toLocaleString()} shares accepted`) : '—'}
                {(rejected + stale) > 0 && <span className={Number(rejPct) >= 5 ? 'text-amber-400' : ''}> · {rejPct} % {t('rejetés', 'rejected')}</span>}
              </div>
            </div>
            <div className="miner-tile">
              <div className="kicker-sm">{t('Température', 'Temperature')}</div>
              <div className={`miner-tile-value ${tempAvg >= 90 ? 'text-rose-400' : tempAvg >= 80 ? 'text-amber-400' : ''}`}>
                {tempAvg > 0 ? <>{tempAvg.toFixed(0)} <span className="miner-tile-unit">°C</span></> : '—'}
              </div>
              <div className="miner-tile-sub">
                {chipTemps.length ? t(`puces jusqu’à ${Math.max(...chipTemps).toFixed(0)} °C`, `chips up to ${Math.max(...chipTemps).toFixed(0)} °C`) : t('moyenne des capteurs', 'sensor average')}
              </div>
            </div>
            <div className="miner-tile">
              <div className="kicker-sm">{t('Consommation', 'Power')}</div>
              <div className="miner-tile-value">{powerW > 0 ? <>{powerW.toFixed(0)} <span className="miner-tile-unit">W</span></> : '—'}</div>
              <div className="miner-tile-sub">
                {efficiencyJth !== null ? `${efficiencyJth.toFixed(1)} J/TH` : hardware?.MPO ? `${t('limite', 'limit')} ${hardware.MPO} W` : '—'}
              </div>
            </div>
            <div className="miner-tile">
              <div className="kicker-sm">{t('Ventilation', 'Fan')}</div>
              <div className="miner-tile-value">{fanPct > 0 ? <>{fanPct} <span className="miner-tile-unit">%</span></> : '—'}</div>
              <div className="miner-tile-sub">
                {fanRpm > 0 ? `${fanRpm.toLocaleString()} rpm · ` : ''}
                {autoMode ? t('automatique', 'automatic') : t('manuelle', 'manual')}
              </div>
            </div>
          </div>
        </section>

        <PageTabs
          layoutId="miner-tabs"
          active={tab}
          onChange={setTab}
          tabs={[
            { id: 'status', label: t('Pilotage', 'Controls') },
            { id: 'charts', label: t('Graphiques', 'Charts') },
            { id: 'timeline', label: t('Historique', 'History') },
            { id: 'settings', label: t('Réglages', 'Settings') },
          ]}
        />

        {tab === 'status' && (
          <div style={cardStyle}>
            <h3 className="text-[15px] font-semibold text-slate-100">{t('Réglages rapides', 'Quick controls')}</h3>
            <p className="mt-1 text-[12.5px] text-slate-500">
              {isOnline && data?.source === 'cgminer'
                ? t('Appliqués tout de suite sur la machine. Pour la fréquence et la tension, passe par Overclock.', 'Applied to the machine right away. For frequency and voltage, use Overclock.')
                : isOnline
                  ? t('Ce mineur se règle depuis la page Overclock (fréquence, tension) ou sa propre interface web.', 'This miner is tuned from the Overclock page (frequency, voltage) or its own web interface.')
                  : t('Disponibles dès que le mineur sera de nouveau en ligne.', 'Available as soon as the miner is back online.')}
            </p>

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
              <>
                <div style={{ borderTop: '1px solid var(--hairline)', paddingTop: 16 }}>
                  <div style={{ ...labelStyle, marginBottom: 10 }}>{t(`Températures des puces (${chipTemps.length} puces)`, `Chip temperatures (${chipTemps.length} chips)`)}</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                    {chipTemps.map((t, i) => (
                      <span key={i} style={{
                        fontSize: 12.5, fontWeight: 500,
                        color: t > 94 ? 'var(--danger)' : t > 88 ? 'var(--accent-strong)' : 'var(--muted-2)',
                      }}>
                        {t}°
                      </span>
                    ))}
                  </div>
                </div>
              </>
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
                        <span style={{ fontSize: 11, color: 'var(--muted-3)', textTransform: 'uppercase' }}>{insight.severity}</span>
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

        {tab === 'status' && (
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

        {/* Charts tab */}
        {tab === 'charts' && (
          <>
            {/* Range selector + Health score */}
            <div style={{ ...cardStyle, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {RANGES.map((r) => (
                  <button key={r} onClick={() => setHistoryRange(r)}
                    style={{
                      padding: '5px 12px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: 12.5, fontWeight: 500,
                      background: historyRange === r ? 'var(--accent)' : 'var(--hairline)',
                      color: historyRange === r ? '#fff' : 'var(--muted-2)',
                      transition: 'background 0.15s',
                    }}>
                    {r}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                {history?.stats && (
                  <span style={{
                    fontSize: 12, color: 'var(--muted-3)',
                  }}>
                    Uptime: <span style={{ color: (history.stats.uptimeRatio * 100) >= 95 ? 'var(--success)' : 'var(--accent-strong)', fontWeight: 600 }}>
                      {(history.stats.uptimeRatio * 100).toFixed(1)}%
                    </span>
                  </span>
                )}
                <HealthGauge score={healthScore} />
              </div>
            </div>

            {historyLoading && !history ? (
              <div style={{ ...cardStyle, display: 'flex', justifyContent: 'center', padding: 40 }}>
                <div style={{ width: 24, height: 24, borderRadius: '50%', border: '2px solid var(--hairline)', borderTopColor: 'var(--accent)', animation: 'spin 0.8s linear infinite' }} />
              </div>
            ) : history?.points?.length ? (
              <>
                {/* Sparkline charts */}
                <div style={{ ...cardStyle }}>
                  <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
                    <Sparkline
                      data={history.points.map((p) => p.hashrateTHs)}
                      label="Hashrate" unit="TH/s" color="var(--accent)"
                      currentValue={history.points[history.points.length - 1]?.hashrateTHs.toFixed(2)}
                    />
                    <Sparkline
                      data={history.points.map((p) => p.tempAvg)}
                      label={t('Température', 'Temperature')} unit="°C" color="var(--accent-strong)"
                      currentValue={history.points[history.points.length - 1]?.tempAvg.toFixed(0)}
                    />
                    <Sparkline
                      data={history.points.map((p) => p.powerW)}
                      label={t('Conso', 'Power')} unit="W" color="var(--info)"
                      currentValue={history.points[history.points.length - 1]?.powerW.toFixed(0)}
                    />
                  </div>
                </div>

                {/* Stats summary */}
                <div style={cardStyle}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 16 }}>
                    {[
                      { label: t('Hashrate moyen', 'Avg hashrate'), value: `${history.stats.avgHashrate.toFixed(2)} TH/s` },
                      { label: t('Temp moyenne', 'Avg temp'), value: `${history.stats.avgTemp.toFixed(1)}°C` },
                      { label: t('Conso moyenne', 'Avg power'), value: `${history.stats.avgPower.toFixed(0)} W` },
                      { label: t('Rejetés', 'Rejected'), value: `${history.stats.rejectedTotal.toLocaleString()} (${history.stats.acceptedTotal + history.stats.rejectedTotal > 0 ? ((history.stats.rejectedTotal / (history.stats.acceptedTotal + history.stats.rejectedTotal)) * 100).toFixed(2) : '0'}%)` },
                    ].map(({ label, value }) => (
                      <div key={label}>
                        <div style={labelStyle}>{label}</div>
                        <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--text-strong)' }}>{value}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <div style={{ ...cardStyle, textAlign: 'center', padding: 40, color: 'var(--muted-3)' }}>
                {t('Aucune donnée de télémétrie sur cette plage.', 'No telemetry data for this range.')}
              </div>
            )}
          </>
        )}

        {tab === 'timeline' && (
          <div style={cardStyle}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <div>
                <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-strong)', margin: 0 }}>{t('Historique des événements', 'Event history')}</h3>
                <p style={{ fontSize: 12.5, color: 'var(--muted-2)', margin: '6px 0 0' }}>{t('Transitions système, alertes, actions manuelles et maintenance auto.', 'System transitions, alerts, manual actions and auto maintenance.')}</p>
              </div>
              <span style={{ fontSize: 12, color: 'var(--muted-3)' }}>{t(`${events.length} événements`, `${events.length} events`)}</span>
            </div>

            {eventsLoading && events.length === 0 ? (
              <div style={{ display: 'flex', justifyContent: 'center', padding: 32 }}>
                <div style={{ width: 24, height: 24, borderRadius: '50%', border: '2px solid var(--hairline)', borderTopColor: 'var(--accent)', animation: 'spin 0.8s linear infinite' }} />
              </div>
            ) : events.length === 0 ? (
              <div style={{ textAlign: 'center', padding: 40, color: 'var(--muted-3)' }}>{t('Aucun événement enregistré pour ce mineur.', 'No event recorded for this miner.')}</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {events.map((event, index) => {
                  const colors = eventColor(event.severity);
                  return (
                    <div key={`${event.ts}-${event.type}-${index}`} style={{
                      display: 'flex', alignItems: 'flex-start', gap: 12, padding: '12px 14px', borderRadius: 10,
                      background: 'var(--background-elevated)', border: '1px solid var(--hairline)',
                    }}>
                      <div style={{ width: 10, height: 10, borderRadius: '50%', marginTop: 6, flexShrink: 0, background: colors.color }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
                          <span style={{
                            fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 9999,
                            background: colors.bg, border: `1px solid ${colors.border}`, color: colors.color,
                          }}>
                            {eventLabel(event)}
                          </span>
                          <span style={{ fontSize: 11.5, color: 'var(--muted-3)' }}>{formatEventTime(event.ts)}</span>
                        </div>
                        <div style={{ fontSize: 13.5, color: 'var(--foreground)', lineHeight: 1.45 }}>{event.message}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === 'settings' && (
          <SettingSection
            icon={Settings2}
            title={t('Réglages du mineur', 'Miner settings')}
            description={t('Le nom affiché partout dans l’application, et le port utilisé pour lui parler (4028 pour la plupart des ASIC).', 'The name shown everywhere in the app, and the port used to talk to it (4028 for most ASICs).')}
          >
            <form
              className="grid gap-4"
              onSubmit={(event) => { event.preventDefault(); void saveSettings(); }}
            >
              {[
                { label: t('Nom', 'Name'), key: 'name' as const, placeholder: t('Nom du mineur', 'Miner name') },
                { label: 'Port', key: 'port' as const, placeholder: '4028' },
              ].map(({ label, key, placeholder }) => (
                <label key={key} className="grid gap-1.5">
                  <span className="text-[12.5px] text-slate-400">{label}</span>
                  <input
                    value={settingsForm[key]}
                    onChange={(e) => setSettingsForm((f) => ({ ...f, [key]: e.target.value }))}
                    placeholder={placeholder}
                    className="ui-input w-full max-w-sm"
                  />
                </label>
              ))}
              <div>
                <button type="submit" className="btn-primary focus-ring">{t('Enregistrer', 'Save')}</button>
              </div>
            </form>
          </SettingSection>
        )}
      </div>
    </>
  );
}
