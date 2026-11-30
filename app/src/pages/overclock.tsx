import { useState, useEffect, useMemo, useCallback } from 'react';
import { TuningTabs } from '@/components/PageTabs';
import { useRouter } from 'next/router';
import Head from 'next/head';
import {
  Gauge,
  Cpu,
  AlertTriangle,
  Zap,
  Wand2,
  X,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { useSmartPolling } from '@/lib/use-smart-polling';
import { useToast } from '@/components/ToastProvider';
import { useDialog } from '@/components/ui';
import { UndoTuningButton } from '@/components/undo-tuning';
import { useT } from '@/lib/i18n';
import { fmtHash } from '@/lib/format';
import { distinctNames } from '@/lib/use-fleet-history';
import {
  TIER_ORDER,
  TIER_META,
  CHIP_FREQ_RANGE,
  CHIP_MAX_VOLTAGE,
  CHIP_MIN_VOLTAGE,
  detectChipFamily,
  detectChipCount,
  resolveProfile,
  clamp,
  type OcTier,
} from '@/lib/overclock';
import { MINER_MODELS, MODEL_ORDER, detectMinerModel, isUnknownHammer, type MinerModelSpec } from '@/lib/miner-models';
import AutotunePanel, { autotuneBlocker, useAutotuneJobs } from '@/components/AutotunePanel';
import type { AutotuneJobView } from '@/server/autotune';

type FleetMiner = {
  id: string;
  name: string;
  ip?: string;
  model?: string;
  chipType?: string;
  online: boolean;
  protocol?: string;
  capabilities?: string[];
  managedBy?: string;
  frequencyMHz?: number;
  coreVoltageMV?: number;
  latest?: { ts?: number; hashrateTHs?: number; tempAvg?: number; tempMax?: number; powerW?: number } | null;
};

type ActiveTier = { tier: OcTier; label: string; source: 'window' | 'default' };

type FleetData = {
  fleet: FleetMiner[];
  ocScheduleEnabled?: boolean;
  ocActiveTier?: ActiveTier | null;
};

/** Le mineur peut-il être piloté en overclock (freq/volt) ou via workmode ? */
function ocSupport(m: FleetMiner): 'freqvolt' | 'mode' | 'none' {
  // Modèle sans fiche (THOR P2…) : le serveur refuse de le régler, la page ne
  // le propose donc pas.
  if (isUnknownHammer(m.model)) return 'none';
  const caps = m.capabilities || [];
  if (caps.includes('frequency') && caps.includes('voltage')) return 'freqvolt';
  if (caps.includes('mode')) return 'mode';
  return 'none';
}

export default function OverclockPage() {
  const { toast } = useToast();
  const t = useT();
  const { data: fleetData } = useSmartPolling<FleetData>(
    async () => {
      const res = await fetch('/api/miner/fleet');
      if (!res.ok) throw new Error('Flotte indisponible');
      return res.json();
    },
    { intervalMs: 15_000, cacheKey: 'fleet' },
  );

  const miners = useMemo(() => (fleetData?.fleet || []).filter((m) => ocSupport(m) !== 'none'), [fleetData]);
  /** Mineurs laissés hors de la page faute de fiche, pour le dire. */
  const unsupportedMiners = useMemo(() => (fleetData?.fleet || []).filter((m) => isUnknownHammer(m.model)), [fleetData]);
  // Cinq « Bitaxe » ne se distinguent pas : « Bitaxe .71 », comme au tableau de bord.
  const names = useMemo(() => distinctNames(fleetData?.fleet || []), [fleetData]);
  const nameOf = (m: FleetMiner) => names.get(m.id) ?? m.name;

  // ---- Application rapide -------------------------------------------------
  const [selectedTier, setSelectedTier] = useState<OcTier>('balanced');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [applying, setApplying] = useState(false);
  const [confirmApply, setConfirmApply] = useState(false);
  const confirmDialog = useDialog<HTMLDivElement>(confirmApply);
  // Dernier reglage annulable, pour revenir en arriere sans retrouver les valeurs.
  const [lastApplied, setLastApplied] = useState<{ batch: string; text: string } | null>(null);

  // Sélectionne par défaut tous les mineurs en ligne pilotables.
  useEffect(() => {
    if (selected.size === 0 && miners.length > 0) {
      setSelected(new Set(miners.filter((m) => m.online).map((m) => m.id)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [miners.length]);

  const toggleMiner = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });

  const allSelected = miners.length > 0 && miners.every((m) => selected.has(m.id));
  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(miners.map((m) => m.id)));

  const selectedMiners = useMemo(() => miners.filter((m) => selected.has(m.id)), [miners, selected]);

  /**
   * Résolution du réglage cible par mineur pour le palier choisi. L'estimation
   * part de ce que le mineur mesure, mis à l'échelle de la fréquence (hashrate)
   * et de f·V² (puissance) : elle suit sa puce, son refroidissement et son
   * firmware. Le catalogue, lui, ne donne qu'un ordre de grandeur : passer de
   * 490 à 525 MHz y affichait une baisse. Il reste le recours sans mesure.
   */
  const preview = useMemo(() => selectedMiners.map((m) => {
    const chip = detectChipFamily({ chipType: m.chipType, model: m.model });
    const count = detectChipCount(m.model);
    const support = ocSupport(m);
    // Paliers du modèle (Gamma, NerdQAxe++…) quand on le reconnaît.
    const profile = resolveProfile(chip, selectedTier, m.model);
    const coreVoltageMV = clamp(profile.coreVoltageMV, CHIP_MIN_VOLTAGE[chip], CHIP_MAX_VOLTAGE[chip]);
    const currentTHs = m.latest?.hashrateTHs || 0;
    const currentW = m.latest?.powerW || 0;
    const freqRatio = support === 'freqvolt' && m.frequencyMHz ? profile.freqMHz / m.frequencyMHz : null;
    const voltRatio = m.coreVoltageMV ? coreVoltageMV / m.coreVoltageMV : 1;
    const measured = freqRatio !== null && currentTHs > 0;
    // ASIC piloté par workmode : l'effet du mode n'est pas chiffrable, on garde
    // sa mesure (le catalogue d'une puce de Bitaxe le ramenait à 1 TH/s).
    if (support === 'mode') {
      return { miner: m, chip, support, freqMHz: profile.freqMHz, coreVoltageMV, measured: currentTHs > 0, targetTHs: currentTHs, currentTHs, targetW: currentW, currentW };
    }
    return {
      miner: m,
      chip,
      support,
      freqMHz: profile.freqMHz,
      coreVoltageMV,
      measured,
      targetTHs: measured ? currentTHs * freqRatio : profile.perChipTHs * count,
      currentTHs,
      targetW: freqRatio !== null && currentW > 0 ? currentW * freqRatio * voltRatio ** 2 : profile.perChipW * count,
      currentW,
    };
  }), [selectedMiners, selectedTier]);

  const catalogCount = preview.filter((p) => !p.measured).length;
  const targetTotalTHs = preview.reduce((s, p) => s + p.targetTHs, 0);
  const currentTotalTHs = preview.reduce((s, p) => s + p.currentTHs, 0);
  const targetTotalW = preview.reduce((s, p) => s + p.targetW, 0);
  // Conso actuelle : seulement si chaque mineur coché la mesure, sinon la
  // comparaison mélangerait mesures et zéros.
  const currentTotalW = preview.every((p) => p.currentW > 0) ? preview.reduce((s, p) => s + p.currentW, 0) : null;

  const runApply = useCallback(async () => {
    if (selectedMiners.length === 0) return;
    setApplying(true);
    setConfirmApply(false);
    try {
      const chipByMiner: Record<string, string> = {};
      selectedMiners.forEach((m) => { if (m.chipType) chipByMiner[m.id] = m.chipType; });
      const res = await fetch('/api/overclock/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minerIds: selectedMiners.map((m) => m.id), tier: selectedTier, chipByMiner }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Échec');
      const ok = (json.results || []).filter((r: { ok: boolean }) => r.ok).length;
      const fail = (json.results || []).length - ok;
      toast(fail ? 'warning' : 'success', `${t('Palier', 'Tier')} ${t(TIER_META[selectedTier].label, TIER_META[selectedTier].labelEn)} ${t('appliqué', 'applied')} : ${ok} OK${fail ? `, ${fail} ${t('en échec', 'failed')}` : ''}`);
      const batch = (json.results || []).find((r: { batch?: string }) => r.batch)?.batch as string | undefined;
      setLastApplied(batch ? {
        batch,
        text: t(
          `Palier ${TIER_META[selectedTier].label} appliqué à ${ok} mineur${ok > 1 ? 's' : ''} à ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.`,
          `${TIER_META[selectedTier].labelEn} tier applied to ${ok} miner${ok > 1 ? 's' : ''} at ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.`,
        ),
      } : null);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('Application échouée', 'Apply failed'));
    } finally {
      setApplying(false);
    }
  }, [selectedMiners, selectedTier, toast, t]);

  // ---- Réglage manuel (expert) -------------------------------------------
  const freqVoltMiners = useMemo(() => miners.filter((m) => ocSupport(m) === 'freqvolt'), [miners]);
  const [manualId, setManualId] = useState('');
  const [manualFreq, setManualFreq] = useState(525);
  const [manualVolt, setManualVolt] = useState(1150);
  const [manualBusy, setManualBusy] = useState(false);

  const manualMiner = freqVoltMiners.find((m) => m.id === manualId);
  const manualChip = manualMiner ? detectChipFamily({ chipType: manualMiner.chipType, model: manualMiner.model }) : 'generic';
  const manualRange = CHIP_FREQ_RANGE[manualChip];
  const manualMaxV = CHIP_MAX_VOLTAGE[manualChip];

  // Arrivée depuis « À traiter » (?miner=…) : ce mineur est choisi d'office
  // et la page descend jusqu'au réglage manuel. Rien ne s'applique sans clic.
  const router = useRouter();
  const requestedMiner = router.isReady && typeof router.query.miner === 'string' ? router.query.miner : '';

  // Initialise les curseurs sur les valeurs actuelles du mineur sélectionné.
  useEffect(() => {
    if (!router.isReady || manualId || freqVoltMiners.length === 0) return;
    const wanted = freqVoltMiners.find((m) => m.id === requestedMiner);
    setManualId((wanted ?? freqVoltMiners[0]).id);
  }, [freqVoltMiners, manualId, requestedMiner, router.isReady]);

  // Une fois ce mineur choisi, la page descend jusqu'a son reglage. Saut
  // immediat, la page posee : un defilement anime lance pendant
  // l'hydratation etait annule en route.
  useEffect(() => {
    if (!requestedMiner || manualId !== requestedMiner) return;
    const timer = setTimeout(() => document.getElementById('reglage-manuel')?.scrollIntoView({ block: 'start' }), 300);
    return () => clearTimeout(timer);
  }, [requestedMiner, manualId]);
  useEffect(() => {
    if (manualMiner) {
      setManualFreq(manualMiner.frequencyMHz || resolveProfile(manualChip, 'balanced', manualMiner.model).freqMHz);
      setManualVolt(manualMiner.coreVoltageMV || resolveProfile(manualChip, 'balanced', manualMiner.model).coreVoltageMV);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualId]);

  const runManual = async () => {
    if (!manualMiner) return;
    setManualBusy(true);
    try {
      const freqMHz = clamp(manualFreq, manualRange.min, manualRange.max);
      const coreVoltageMV = clamp(manualVolt, CHIP_MIN_VOLTAGE[manualChip], manualMaxV);
      const res = await fetch('/api/overclock/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          minerIds: [manualMiner.id],
          custom: { freqMHz, coreVoltageMV },
          chipByMiner: manualMiner.chipType ? { [manualMiner.id]: manualMiner.chipType } : {},
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Échec');
      // La route répond 200 même si le mineur a refusé le réglage : sans ce
      // contrôle, un échec s'affichait comme un succès.
      const result = (json.results || [])[0] as { ok?: boolean; error?: string } | undefined;
      if (!result?.ok) throw new Error(result?.error || t('Le mineur n’a pas accepté le réglage', 'The miner did not accept the setting'));
      toast('success', `${manualMiner.name} → ${freqMHz} MHz / ${coreVoltageMV} mV`);
      const batch = (json.results || []).find((r: { batch?: string }) => r.batch)?.batch as string | undefined;
      setLastApplied(batch ? {
        batch,
        text: t(
          `${manualMiner.name} réglé à ${freqMHz} MHz / ${coreVoltageMV} mV à ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.`,
          `${manualMiner.name} set to ${freqMHz} MHz / ${coreVoltageMV} mV at ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.`,
        ),
      } : null);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('Application échouée', 'Apply failed'));
    } finally {
      setManualBusy(false);
    }
  };

  const resetStock = async () => {
    if (!manualMiner) return;
    const stock = resolveProfile(manualChip, 'balanced', manualMiner.model);
    setManualFreq(stock.freqMHz);
    setManualVolt(stock.coreVoltageMV);
  };


  const needsConfirm = selectedTier === 'extreme' || selectedMiners.length > 1;
  const onApplyClick = () => {
    if (selectedMiners.length === 0) return;
    if (needsConfirm) setConfirmApply(true);
    else void runApply();
  };

  const activeTier = fleetData?.ocActiveTier;

  // ---- Réglage auto (banc d'essai) ----------------------------------------
  const { jobs: autotuneJobs, now: autotuneNow, schedule: autotuneSchedule, refetch: refetchAutotune } = useAutotuneJobs();
  const jobByMiner = useMemo(() => new Map(autotuneJobs.map((job) => [job.minerId, job])), [autotuneJobs]);
  const [autoSelected, setAutoSelected] = useState<Set<string>>(new Set());
  const toggleAuto = (id: string) =>
    setAutoSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  // Depuis la carte d'un mineur : ce seul mineur coché, et le panneau en vue.
  const focusAutotune = (id: string) => {
    setAutoSelected(new Set([id]));
    document.getElementById('reglage-auto')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <>
      <Head><title>{`${t('Réglages', 'Tuning')} · FindMyMiners`}</title></Head>

      <div className="space-y-6">
        <TuningTabs active="tiers" />
        {/* Intro pédagogique */}
        <section className="nova-glass rounded-2xl p-6 relative overflow-hidden">
          <div className="absolute inset-0 pointer-events-none bg-[radial-gradient(circle_at_top_right,rgba(247,147,26,0.10),transparent_40%)]" />
          <div className="relative">
            <div className="flex items-center gap-3 mb-3">
              <div className="w-10 h-10 rounded-xl bg-btc-500/10 border border-btc-500/25 flex items-center justify-center">
                <Gauge className="w-5 h-5 text-btc-500" />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-slate-100">{t('Régler la puissance de tes mineurs', 'Tune your miners’ power')}</h2>
                <p className="text-[13px] text-slate-400">{t('Deux réglages, et deux seulement.', 'Two settings, and only two.')}</p>
              </div>
              {activeTier && (
                <span className={`ml-auto flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-semibold ${TIER_META[activeTier.tier].chip} ${TIER_META[activeTier.tier].text}`}>
                  {t('Palier actif', 'Active tier')} : {t(TIER_META[activeTier.tier].label, TIER_META[activeTier.tier].labelEn)}
                  <span className="text-slate-500 font-normal">({activeTier.source === 'window' ? activeTier.label : t('planning', 'schedule')})</span>
                </span>
              )}
            </div>
            <p className="text-[12.5px] text-slate-400 leading-relaxed max-w-3xl mb-3">
              {t(
                'La fréquence (MHz) est la vitesse de la puce ; la tension (mV) la tient stable à cette vitesse. Plus haut : plus de hashrate, de chaleur et de watts. Trop bas : la puce fait des erreurs. Le meilleur réglage dépend surtout du refroidissement de chaque machine.',
                'Frequency (MHz) is the chip’s speed; voltage (mV) keeps it stable at that speed. Higher: more hashrate, heat and watts. Too low: the chip makes errors. The best setting mostly depends on each machine’s cooling.',
              )}
            </p>
            <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/25 bg-rose-500/[0.07] px-4 py-3 max-w-3xl">
              <AlertTriangle className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />
              <p className="text-[12.5px] text-rose-200/90 leading-relaxed">
                {t(
                  'Réglages avancés, à tes risques : une tension trop haute ou un refroidissement insuffisant use les puces, voire les abîme. Tu restes responsable des valeurs appliquées. Monte par paliers et surveille la température.',
                  'Advanced settings, at your own risk: too high a voltage or weak cooling wears the chips, or damages them. You remain responsible for the values you apply. Step up gradually and watch the temperature.',
                )}
              </p>
            </div>
          </div>
        </section>

        {/* Mes mineurs : où en est chacun, face à l'usine de son modèle */}
        {freqVoltMiners.length > 0 && (
          <section className="nova-glass rounded-2xl p-6">
            <div className="flex flex-wrap items-center gap-2 mb-4">
              <Cpu className="w-[18px] h-[18px] text-blue-400" />
              <h3 className="text-sm font-semibold text-slate-200">{t('Mes mineurs', 'My miners')}</h3>
              <span className="text-xs text-slate-500">{t('réglage actuel face à l’usine de chaque modèle', 'current settings against each model’s stock')}</span>
            </div>
            {unsupportedMiners.length > 0 && (
              <p className="mb-4 text-[12.5px] text-amber-300/90">
                {unsupportedMiners.map((m) => nameOf(m)).join(', ')}{' '}
                {t(
                  ': pas de fiche pour ce modèle, FindMyMiners ne touche ni à sa fréquence ni à sa tension. Règle-le depuis sa propre interface.',
                  ': no profile for this model, FindMyMiners leaves its frequency and voltage alone. Tune it from its own interface.',
                )}
              </p>
            )}
            <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
              {freqVoltMiners.map((m) => (
                <MinerTuneCard
                  key={m.id}
                  miner={m}
                  name={nameOf(m)}
                  job={jobByMiner.get(m.id)}
                  blocker={autotuneBlocker(m, jobByMiner.get(m.id), t)}
                  onAutotune={() => focusAutotune(m.id)}
                />
              ))}
            </div>
          </section>
        )}

        <AutotunePanel
          miners={freqVoltMiners}
          nameOf={(miner) => names.get(miner.id) ?? miner.name}
          selected={autoSelected}
          onToggle={toggleAuto}
          jobs={autotuneJobs}
          now={autotuneNow}
          schedule={autotuneSchedule}
          refetch={refetchAutotune}
        />

        {/* Application rapide */}
        <section className="nova-glass rounded-2xl p-6">
          <div className="flex items-center gap-2 mb-4">
            <Zap className="w-[18px] h-[18px] text-btc-500" />
            <h3 className="text-sm font-semibold text-slate-200">{t('Paliers rapides, sans test', 'Quick tiers, no test')}</h3>
            <span className="text-xs text-slate-500">{t('quatre réglages tout faits pour chaque modèle, du plus sobre au plus poussé', 'four ready-made settings per model, from tamest to most pushed')}</span>
          </div>

          {/* Sélecteur de palier */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
            {TIER_ORDER.map((tier) => {
              const meta = TIER_META[tier];
              const active = selectedTier === tier;
              return (
                <button
                  key={tier}
                  onClick={() => setSelectedTier(tier)}
                  className={`focus-ring text-left rounded-xl border p-3.5 transition-all ${active ? `${meta.chip} ring-2 ${meta.ring}` : 'border-white/5 bg-white/[0.02] hover:bg-white/[0.04]'}`}
                >
                  <div className="flex items-center gap-2 mb-1">
                    <span className={`text-sm font-semibold ${active ? meta.text : 'text-slate-200'}`}>{t(meta.label, meta.labelEn)}</span>
                    {meta.danger && <AlertTriangle className="w-3.5 h-3.5 text-rose-400 ml-auto" />}
                  </div>
                  <p className="text-[11px] text-slate-500 leading-snug">{t(meta.short, meta.shortEn)}</p>
                </button>
              );
            })}
          </div>

          <p className="text-[12px] text-slate-400 mb-4 leading-relaxed">{t(TIER_META[selectedTier].desc, TIER_META[selectedTier].descEn)}</p>

          {/* Liste des mineurs */}
          {miners.length === 0 ? (
            <div className="text-sm text-slate-500 py-8 text-center border border-dashed border-white/10 rounded-xl">
              {t('Aucun mineur pilotable détecté. Les Bitaxe (AxeOS) et ASIC CGMiner apparaissent ici une fois en ligne.', 'No controllable miner detected. Bitaxe (AxeOS) and CGMiner ASICs show up here once online.')}
            </div>
          ) : (
            <div className="rounded-xl border border-white/5 overflow-hidden">
              <div className="flex items-center gap-3 px-4 py-2.5 bg-white/[0.02] border-b border-white/5 text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
                <input type="checkbox" checked={allSelected} onChange={toggleAll} className="accent-btc-500 w-3.5 h-3.5" />
                <span className="flex-1">{t('Mineur', 'Miner')}</span>
                <span className="w-24 hidden sm:block">{t('Puce', 'Chip')}</span>
                <span className="w-28 text-right">{t('Actuel', 'Current')}</span>
                <span className="w-32 text-right">{t('Cible', 'Target')} ({t(TIER_META[selectedTier].label, TIER_META[selectedTier].labelEn)})</span>
              </div>
              {preview.length === 0 && (
                <div className="px-4 py-6 text-center text-[13px] text-slate-500">{t('Coche au moins un mineur pour voir l’aperçu.', 'Tick at least one miner to see the preview.')}</div>
              )}
              {miners.map((m) => {
                const chip = detectChipFamily({ chipType: m.chipType, model: m.model });
                const support = ocSupport(m);
                const profile = resolveProfile(chip, selectedTier, m.model);
                const isSel = selected.has(m.id);
                const v = clamp(profile.coreVoltageMV, CHIP_MIN_VOLTAGE[chip], CHIP_MAX_VOLTAGE[chip]);
                return (
                  <div key={m.id} className={`flex items-center gap-3 px-4 py-3 border-b border-white/5 last:border-0 transition-colors ${isSel ? 'bg-btc-500/[0.04]' : 'hover:bg-white/[0.02]'}`}>
                    <input type="checkbox" checked={isSel} onChange={() => toggleMiner(m.id)} className="accent-btc-500 w-3.5 h-3.5" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={`w-1.5 h-1.5 rounded-full ${m.online ? 'bg-emerald-500 dot-glow-emerald' : 'bg-slate-600'}`} />
                        <span className="text-[13px] font-medium text-slate-200 truncate">{nameOf(m)}</span>
                      </div>
                      <span className="text-[11px] text-slate-500">{m.model || m.protocol}</span>
                    </div>
                    <span className="w-24 hidden sm:flex items-center gap-1.5 text-[11px] text-slate-400">
                      <Cpu className="w-3 h-3 text-slate-500" />{chip === 'generic' ? '—' : chip}
                    </span>
                    <span className="w-28 text-right text-[12px] font-mono text-slate-400">
                      {support === 'freqvolt'
                        ? (m.frequencyMHz ? `${m.frequencyMHz} / ${m.coreVoltageMV || '?'}` : '—')
                        : fmtHash(m.latest?.hashrateTHs || 0)}
                    </span>
                    <span className="w-32 text-right text-[12px] font-mono">
                      {support === 'freqvolt'
                        ? <span className={TIER_META[selectedTier].text}>{profile.freqMHz} MHz / {v} mV</span>
                        : <span className="text-slate-300">mode {selectedTier === 'eco' ? t('éco', 'eco') : selectedTier === 'balanced' ? 'normal' : 'perf'}</span>}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Barre d'action */}
          {selectedMiners.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 mt-4">
              <div className="grid gap-1 text-[12px] text-slate-400">
                <div>
                  {t('Hashrate estimé', 'Estimated hashrate')} : <span className="font-mono text-slate-300">{fmtHash(currentTotalTHs)}</span>
                  <span className="text-slate-600 mx-1.5">→</span>
                  <span className={`font-mono ${targetTotalTHs >= currentTotalTHs ? 'text-emerald-400' : 'text-amber-400'}`}>{fmtHash(targetTotalTHs)}</span>
                  <span className="text-slate-600 ml-2">
                    {t(`sur ${selectedMiners.length} mineur(s)`, `on ${selectedMiners.length} miner(s)`)}
                    {catalogCount === 0
                      ? t(', d’après leurs mesures', ', from their readings')
                      : t(`, dont ${catalogCount} d’après le catalogue (sans mesure)`, `, ${catalogCount} from the catalog (no reading)`)}
                  </span>
                </div>
                {targetTotalW > 0 && (
                  <div>
                    {t('Conso estimée', 'Estimated power')} :{' '}
                    {currentTotalW !== null && <><span className="font-mono text-slate-300">{Math.round(currentTotalW)} W</span><span className="text-slate-600 mx-1.5">→</span></>}
                    <span className={`font-mono ${currentTotalW !== null && targetTotalW > currentTotalW ? 'text-amber-400' : 'text-emerald-400'}`}>{Math.round(targetTotalW)} W</span>
                    <span className="text-slate-600 ml-2">{t('plus de watts = plus de chaleur', 'more watts = more heat')}</span>
                  </div>
                )}
              </div>
              <button
                onClick={onApplyClick}
                disabled={applying}
                className={`focus-ring px-4 py-2 rounded-lg text-sm font-semibold transition-colors disabled:opacity-50 ${selectedTier === 'extreme' ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30 hover:bg-rose-500/25' : 'bg-btc-500/15 text-btc-400 border border-btc-500/30 hover:bg-btc-500/25'}`}
              >
                {applying ? t('Application…', 'Applying…') : `${t('Appliquer', 'Apply')} ${TIER_META[selectedTier].label} ${t('à', 'to')} ${selectedMiners.length} ${t('mineur(s)', 'miner(s)')}`}
              </button>
            </div>
          )}

          {/* Le dernier reglage se defait d'un geste, valeurs d'avant comprises. */}
          {lastApplied && (
            <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-white/10 bg-white/[0.02] px-4 py-3 text-[12.5px] text-slate-300">
              <span className="flex-1 min-w-[12rem]">{lastApplied.text}</span>
              <UndoTuningButton batch={lastApplied.batch} onDone={() => setLastApplied(null)} />
            </div>
          )}

          {/* Filet de sécurité : rassure au moment où on pousse les machines. */}
          {(selectedTier === 'turbo' || selectedTier === 'extreme') && selectedMiners.length > 0 && (
            <div className="mt-4 flex items-start gap-2.5 rounded-md border border-emerald-400/20 bg-emerald-400/[0.05] px-4 py-3 text-[12.5px] leading-relaxed text-slate-300">
              <ShieldCheck className="w-4 h-4 mt-0.5 shrink-0 text-emerald-400" />
              <span>
                {t(
                  'Filet de sécurité : pendant 30 minutes, chaque mineur est surveillé. S’il dépasse 75 °C (Bitaxe, NerdAxe, THOR) ou 85 °C (ASIC), il revient seul en Équilibré et tu es prévenu.',
                  'Safety net: for 30 minutes, every miner is watched. If it goes above 75 °C (Bitaxe, NerdAxe, THOR) or 85 °C (ASIC), it returns to Balanced on its own and you get notified.',
                )}
              </span>
            </div>
          )}
        </section>

        {/* Catalogue + réglage manuel */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          {/* Références : les fiches des modèles et leurs sources */}
          <section className="nova-glass rounded-2xl p-6">
            <div className="flex items-center gap-2 mb-4">
              <Cpu className="w-[18px] h-[18px] text-blue-400" />
              <h3 className="text-sm font-semibold text-slate-200">{t('Références : modèles, limites et sources', 'References: models, limits and sources')}</h3>
            </div>
            <div className="space-y-2">
              {MODEL_ORDER.map((id) => <ModelReference key={id} spec={MINER_MODELS[id]} />)}
            </div>
            <p className="text-[11px] text-slate-500 mt-4 leading-relaxed">
              {t(
                'Valeurs relevées en octobre 2026 chez les fabricants et dans les bancs d’essai de la communauté. Elles bornent les paliers et le réglage auto ; le hashrate réel dépend du refroidissement et du silicium.',
                'Values gathered in October 2026 from makers and community benchmarks. They bound the tiers and the auto-tune; real hashrate depends on cooling and silicon.',
              )}
            </p>
          </section>

          {/* Réglage manuel expert */}
          <section id="reglage-manuel" className="nova-glass rounded-2xl p-6 scroll-mt-20">
            <div className="flex items-center gap-2 mb-4">
              <Wand2 className="w-[18px] h-[18px] text-btc-500" />
              <h3 className="text-sm font-semibold text-slate-200">{t('Régler une seule machine à la main', 'Tune one machine by hand')}</h3>
            </div>
            {requestedMiner && requestedMiner === manualId && (
              <p className="mb-4 rounded-md border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2 text-[12.5px] text-amber-200">
                {t(
                  'Ses puces font trop d’erreurs : baisse la fréquence d’un cran (25 MHz environ), ou monte un peu la tension, puis applique. Le changement s’annule d’un clic depuis sa fiche.',
                  'Its chips make too many errors: lower the frequency one step (about 25 MHz), or raise the voltage a little, then apply. The change can be undone in one click from its page.',
                )}
              </p>
            )}
            {freqVoltMiners.length === 0 ? (
              <div className="text-sm text-slate-500 py-8 text-center border border-dashed border-white/10 rounded-xl">
                {t('Aucun mineur AxeOS (freq/voltage) en ligne. Le réglage manuel n’est disponible que pour les Bitaxe.', 'No AxeOS miner (freq/voltage) online. Manual tuning is only available for Bitaxe devices.')}
              </div>
            ) : (
              <div className="space-y-5">
                <div>
                  <label htmlFor="manual-miner" className="block text-[12px] text-slate-400 mb-1.5">{t('Mineur', 'Miner')}</label>
                  <select id="manual-miner" value={manualId} onChange={(e) => setManualId(e.target.value)} className="focus-ring w-full bg-obsidian-950 border border-white/10 rounded-lg py-2 px-3 text-sm text-slate-200">
                    {freqVoltMiners.map((m) => (
                      <option key={m.id} value={m.id} style={{ background: 'var(--background-elevated)' }}>{nameOf(m)} · {detectChipFamily({ chipType: m.chipType, model: m.model })}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="manual-freq" className="text-[12px] text-slate-400">{t('Fréquence', 'Frequency')}</label>
                    <span className="text-[12px] font-mono text-btc-400">{manualFreq} MHz</span>
                  </div>
                  <input id="manual-freq" type="range" min={manualRange.min} max={manualRange.max} step={5} value={clamp(manualFreq, manualRange.min, manualRange.max)} onChange={(e) => setManualFreq(Number(e.target.value))} className="w-full accent-btc-500" />
                  <div className="flex justify-between text-[11px] text-slate-600 mt-0.5"><span>{manualRange.min}</span><span>{manualRange.max} MHz</span></div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="manual-volt" className="text-[12px] text-slate-400">{t('Tension cœur', 'Core voltage')}</label>
                    <span className={`text-[12px] font-mono ${manualVolt > manualMaxV - 50 ? 'text-rose-400' : 'text-slate-300'}`}>{manualVolt} mV</span>
                  </div>
                  <input id="manual-volt" type="range" min={CHIP_MIN_VOLTAGE[manualChip]} max={manualMaxV} step={5} value={clamp(manualVolt, CHIP_MIN_VOLTAGE[manualChip], manualMaxV)} onChange={(e) => setManualVolt(Number(e.target.value))} className="w-full accent-btc-500" />
                  <div className="flex justify-between text-[11px] text-slate-600 mt-0.5"><span>{CHIP_MIN_VOLTAGE[manualChip]}</span><span>{manualMaxV} mV (max {manualChip})</span></div>
                </div>

                {manualVolt > manualMaxV - 50 && (
                  <div className="flex items-start gap-2 text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg p-2.5">
                    <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                    {t('Tu approches de la tension maximale sûre de cette puce. Assure-toi d’un refroidissement renforcé.', 'You’re nearing this chip’s safe voltage limit. Make sure cooling is reinforced.')}
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <button onClick={runManual} disabled={manualBusy} className="focus-ring flex-1 px-4 py-2 rounded-lg text-sm font-semibold bg-btc-500/15 text-btc-400 border border-btc-500/30 hover:bg-btc-500/25 transition-colors disabled:opacity-50">
                    {manualBusy ? t('Application…', 'Applying…') : t('Appliquer à ce mineur', 'Apply to this miner')}
                  </button>
                  <button onClick={resetStock} className="focus-ring px-3 py-2 rounded-lg text-sm text-slate-400 border border-white/10 hover:text-slate-200 hover:bg-white/[0.04] transition-colors" title={t('Revenir aux valeurs d’usine', 'Reset to stock values')}>
                    <RotateCcw className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Confirmation d'application (flotte / extrême) */}
      {confirmApply && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" data-modal-overlay onClick={() => setConfirmApply(false)}>
          <div className="absolute inset-0 bg-obsidian-950/70 backdrop-blur-sm" />
          <div
            ref={confirmDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-apply-title"
            tabIndex={-1}
            className="relative w-full max-w-lg nova-glass rounded-2xl p-6 focus:outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 mb-1">
              {selectedTier === 'extreme'
                ? <AlertTriangle className="w-5 h-5 text-rose-400" />
                : <Zap className="w-5 h-5 text-btc-500" />}
              <h3 id="confirm-apply-title" className="text-base font-semibold text-slate-100">{t('Confirmer l’application', 'Confirm apply')}</h3>
              <button type="button" onClick={() => setConfirmApply(false)} aria-label={t('Fermer', 'Close')} className="focus-ring ml-auto p-1 text-slate-500 hover:text-slate-200"><X className="w-4 h-4" /></button>
            </div>
            <p className="text-[13px] text-slate-400 mb-4">
              {t('Palier', 'Tier')} <span className={`font-semibold ${TIER_META[selectedTier].text}`}>{TIER_META[selectedTier].label}</span> {t('sur', 'on')} <strong className="text-slate-200">{selectedMiners.length}</strong> {t('mineur(s)', 'miner(s)')}.
              {selectedTier === 'extreme' && <span className="block mt-1 text-rose-300">{t('⚠ Palier extrême : refroidissement renforcé requis, risque d’usure accélérée.', '⚠ Extreme tier: reinforced cooling required, risk of accelerated wear.')}</span>}
            </p>
            <div className="max-h-52 overflow-y-auto rounded-lg border border-white/5 divide-y divide-white/5 mb-4">
              {preview.map((p) => (
                <div key={p.miner.id} className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]">
                  <span className="text-slate-300 truncate">{p.miner.name}</span>
                  <span className="font-mono text-slate-400 shrink-0">
                    {p.support === 'freqvolt' ? `${p.freqMHz} MHz / ${p.coreVoltageMV} mV` : `mode ${selectedTier === 'eco' ? t('éco', 'eco') : selectedTier === 'balanced' ? 'normal' : 'perf'}`}
                  </span>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setConfirmApply(false)} className="focus-ring px-4 py-2 rounded-lg text-sm text-slate-300 border border-white/10 hover:bg-white/[0.04]">{t('Annuler', 'Cancel')}</button>
              <button onClick={() => void runApply()} className={`focus-ring px-4 py-2 rounded-lg text-sm font-semibold ${selectedTier === 'extreme' ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30' : 'bg-btc-500/20 text-btc-300 border border-btc-500/40 hover:bg-btc-500/30'}`}>{t('Confirmer', 'Confirm')}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

const RUNNING_STATES = ['baseline', 'settling', 'measuring', 'restoring'];

/** Un mineur réglable : son réglage face à l'usine de son modèle, et son test. */
function MinerTuneCard({ miner, name, job, blocker, onAutotune }: {
  miner: FleetMiner;
  name: string;
  job?: AutotuneJobView;
  blocker: string | null;
  onAutotune: () => void;
}) {
  const t = useT();
  const spec = detectMinerModel({ model: miner.model, chipType: miner.chipType });
  const freq = miner.frequencyMHz;
  const volt = miner.coreVoltageMV;
  const hashrate = miner.latest?.hashrateTHs || 0;
  const power = miner.latest?.powerW || 0;
  const jth = hashrate > 0 && power > 0 ? power / hashrate : 0;
  const temp = miner.latest?.tempAvg || 0;
  const running = Boolean(job && RUNNING_STATES.includes(job.state));

  let badge: { fr: string; en: string; cls: string } | null = null;
  if (spec && freq && volt) {
    const stock = spec.stock;
    if (freq > stock.freqMHz || volt > stock.coreVoltageMV + 25) {
      badge = { fr: 'au-dessus de l’usine', en: 'above stock', cls: 'border-amber-400/30 text-amber-300' };
    } else if (freq === stock.freqMHz && Math.abs(volt - stock.coreVoltageMV) <= 10) {
      badge = { fr: 'usine', en: 'stock', cls: 'border-white/10 text-slate-400' };
    } else {
      badge = { fr: 'sous l’usine', en: 'below stock', cls: 'border-emerald-400/30 text-emerald-300' };
    }
  }
  const best = job && !running ? job.best : undefined;

  return (
    <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-4 flex flex-col gap-1.5">
      <div className="flex items-center gap-2 min-w-0">
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${miner.online ? 'bg-emerald-500 dot-glow-emerald' : 'bg-slate-600'}`} />
        <span className="text-[13.5px] font-semibold text-slate-100 truncate">{name}</span>
        {badge && <span className={`ml-auto shrink-0 text-[11px] px-1.5 py-0.5 rounded border ${badge.cls}`}>{t(badge.fr, badge.en)}</span>}
      </div>
      <div className="text-[11.5px] text-slate-500">
        {spec ? `${spec.label} · ${spec.chips} ${t(spec.chips > 1 ? 'puces' : 'puce', spec.chips > 1 ? 'chips' : 'chip')}` : miner.model || '—'}
      </div>
      <div className="font-mono text-[13px] text-slate-200">
        {freq ? `${freq} MHz / ${volt ?? '?'} mV` : '—'}
        {spec && <span className="text-slate-500 text-[11px]"> · {t('usine', 'stock')} {spec.stock.freqMHz}/{spec.stock.coreVoltageMV}</span>}
      </div>
      {/* Hors ligne : ces chiffres sont sa derniere mesure, pas son etat. */}
      <div className={`font-mono text-[12px] ${miner.online ? 'text-slate-400' : 'text-slate-600'}`}>
        {!miner.online && (
          <span className="font-sans">
            {miner.latest?.ts
              ? t(`Dernière mesure à ${new Date(miner.latest.ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })} : `, `Last reading at ${new Date(miner.latest.ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}: `)
              : t('Dernière mesure : ', 'Last reading: ')}
          </span>
        )}
        {fmtHash(hashrate)} · {power ? `${power.toFixed(1)} W` : '— W'} · {jth ? `${jth.toFixed(1)} J/TH` : '— J/TH'} · {temp ? `${Math.round(temp)} °C` : '— °C'}
      </div>
      {running && job && (
        <div className="text-[11.5px] text-btc-400">
          {t('Réglage auto en cours', 'Auto-tune running')}{job.points.length ? ` · ${t('point', 'point')} ${job.points.length + 1}` : ''}
        </div>
      )}
      {best && !best.isOriginal && (
        <div className="text-[11.5px] text-emerald-300">
          {t('Résultat prêt', 'Result ready')} : {best.freqMHz}/{best.applyVoltageMV} · {best.jth ? `${best.jth.toFixed(1)} J/TH` : fmtHash(best.hashrateTHs)}
        </div>
      )}
      <div className="flex items-center gap-2 mt-1">
        <button
          type="button"
          onClick={onAutotune}
          disabled={Boolean(blocker) && !running && !best}
          className="focus-ring inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold bg-btc-500/10 text-btc-400 border border-btc-500/25 hover:bg-btc-500/20 transition-colors disabled:opacity-40"
        >
          <Wand2 className="w-3.5 h-3.5" />
          {running || best ? t('Voir le test', 'See the test') : t('Réglage auto', 'Auto-tune')}
        </button>
        {blocker && !running && <span className="text-[11px] text-slate-600">{blocker}</span>}
      </div>
    </div>
  );
}

/** Fiche d'un modèle : paliers, bornes du réglage auto, limites et sources. */
function ModelReference({ spec }: { spec: MinerModelSpec }) {
  const t = useT();
  return (
    <details className="rounded-lg border border-white/5 bg-white/[0.02] px-3 py-2">
      <summary className="cursor-pointer flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12.5px]">
        <span className="font-semibold text-slate-200">{spec.label}</span>
        <span className="text-slate-500">{spec.chips}× {spec.chip}</span>
        <span className="font-mono text-slate-400 ml-auto">{t('usine', 'stock')} {spec.stock.freqMHz} MHz / {spec.stock.coreVoltageMV} mV</span>
      </summary>
      <div className="mt-3 space-y-2 text-[12px] text-slate-400">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {TIER_ORDER.map((tier) => {
            const meta = TIER_META[tier];
            const point = spec.tiers[tier];
            return (
              <div key={tier} className={`rounded-md border p-2 ${meta.chip}`}>
                <div className={`text-[11px] font-semibold mb-0.5 ${meta.text}`}>{t(meta.label, meta.labelEn)}</div>
                <div className="font-mono text-slate-200">{point.freqMHz} MHz</div>
                <div className="font-mono text-slate-400">{point.coreVoltageMV} mV</div>
              </div>
            );
          })}
        </div>
        <div>
          {t('Réglage auto', 'Auto-tune')} : {spec.search.freqMin}–{spec.search.freqMax} MHz, {spec.search.voltMin}–{spec.search.voltMax} mV ·{' '}
          {t('puce', 'chip')} ≤ {spec.asicMaxC} °C{spec.vrMaxC ? ` · VR ≤ ${spec.vrMaxC} °C` : ''} · ≤ {spec.powerLimitW} W
        </div>
        <div className="text-slate-500">{t(spec.powerNote, spec.powerNoteEn)}</div>
        {spec.note && <div className="text-slate-500">{t(spec.note, spec.noteEn || spec.note)}</div>}
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {spec.sources.map((source) => (
            <li key={source.url}>
              <a href={source.url} target="_blank" rel="noopener noreferrer" className="focus-ring text-blue-300/90 hover:text-blue-200 hover:underline">{source.label}</a>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
