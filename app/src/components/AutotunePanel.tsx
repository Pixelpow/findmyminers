/**
 * Overclock › Réglage auto : lancer le banc d'essai (server/autotune), le
 * suivre, puis appliquer le meilleur point s'il convient.
 *
 * Le mineur revient toujours à son réglage de départ à la fin du test : rien
 * ne s'applique sans le bouton « Appliquer ce réglage ».
 */
import { useCallback, useMemo, useState } from 'react';
import { FlaskConical, Play, X, Check, Trash2, AlertTriangle, ShieldCheck } from 'lucide-react';
import { useSmartPolling } from '@/lib/use-smart-polling';
import { useToast } from '@/components/ToastProvider';
import { useDialog } from '@/components/ui';
import { useT } from '@/lib/i18n';
import { fmtHash } from '@/lib/format';
import {
  AUTOTUNE_GOALS,
  MINER_MODELS,
  autotuneEstimateMinutes,
  detectMinerModel,
  type AutotuneGoal,
  type MinerModelSpec,
} from '@/lib/miner-models';
import type { AutotuneJobView, AutotunePoint, AutotuneState } from '@/server/autotune';

export type AutotuneMiner = {
  id: string;
  name: string;
  model?: string;
  chipType?: string;
  online: boolean;
  capabilities?: string[];
  managedBy?: string;
};

type Translate = (fr: string, en: string) => string;

const GOAL_META: Record<AutotuneGoal, { fr: string; en: string; descFr: string; descEn: string }> = {
  efficiency: {
    fr: 'Efficacité', en: 'Efficiency',
    descFr: 'Le moins de watts par TH : la tension la plus basse que chaque fréquence tient, sans dépasser l’usine.',
    descEn: 'The fewest watts per TH: the lowest voltage each frequency holds, never above stock.',
  },
  balanced: {
    fr: 'Équilibre', en: 'Balanced',
    descFr: 'Autour de l’usine : le meilleur rendement parmi les points à 95 % du meilleur hashrate.',
    descEn: 'Around stock: the best efficiency among points within 95 % of the top hashrate.',
  },
  hashrate: {
    fr: 'Hashrate max', en: 'Max hashrate',
    descFr: 'Le plus haut que la machine tient sous ses limites de température et de puissance.',
    descEn: 'The highest the machine holds within its temperature and power limits.',
  },
};

const STATE_LABEL: Record<AutotuneState, [string, string]> = {
  baseline: ['Mesure de départ', 'Baseline'],
  settling: ['Stabilisation', 'Settling'],
  measuring: ['Mesure', 'Measuring'],
  restoring: ['Retour au réglage de départ', 'Restoring original settings'],
  done: ['Terminé', 'Done'],
  cancelled: ['Annulé', 'Cancelled'],
  failed: ['Arrêté', 'Stopped'],
};

const ACTIVE_STATES: AutotuneState[] = ['baseline', 'settling', 'measuring', 'restoring'];

const STATUS_LABEL: Record<AutotunePoint['status'], [string, string]> = {
  stable: ['stable', 'stable'],
  unstable: ['instable', 'unstable'],
  hot: ['trop chaud', 'too hot'],
  power: ['trop gourmand', 'too much power'],
};

function durationLabel(minutes: number): string {
  if (minutes < 60) return `≈ ${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = Math.round((minutes % 60) / 5) * 5;
  return `≈ ${h} h${m ? ` ${String(m).padStart(2, '0')}` : ''}`;
}

const pct = (from: number, to: number) => (from > 0 ? Math.round(((to - from) / from) * 100) : 0);
const signed = (value: number) => `${value > 0 ? '+' : ''}${value} %`;

export function useAutotuneJobs() {
  const fetchJobs = useCallback(async () => {
    const res = await fetch('/api/overclock/autotune');
    if (!res.ok) throw new Error('Réglage auto indisponible');
    return res.json() as Promise<{ jobs: AutotuneJobView[]; now: number; schedule?: AutotuneSchedule | null }>;
  }, []);
  const { data, refetch } = useSmartPolling(fetchJobs, { intervalMs: 15_000, cacheKey: 'autotune' });
  return { jobs: data?.jobs ?? [], now: data?.now ?? 0, schedule: data?.schedule ?? null, refetch };
}

export type AutotuneSchedule = {
  enabled: boolean;
  goal: AutotuneGoal;
  hour: number;
  everyDays: 0 | 30 | 90;
  lastRunAt?: number;
  minerIds?: string[];
};

/**
 * Programmer le test la nuit (heures creuses, personne pour entendre les
 * ventilateurs) : une fois, chaque mois ou chaque trimestre — la température
 * de la pièce change avec les saisons, et le meilleur point avec elle.
 */
function ScheduleRow({ goal, minerIds, schedule, refetch }: {
  goal: AutotuneGoal;
  minerIds: string[];
  schedule: AutotuneSchedule | null;
  refetch: () => Promise<unknown> | void;
}) {
  const t = useT();
  const { toast } = useToast();
  const [hour, setHour] = useState(schedule?.hour ?? 1);
  const [everyDays, setEveryDays] = useState<0 | 30 | 90>(schedule?.everyDays ?? 0);
  const [busy, setBusy] = useState(false);

  const save = async (enabled: boolean) => {
    setBusy(true);
    try {
      const res = await fetch('/api/overclock/autotune', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'schedule', schedule: { enabled, goal, hour, everyDays, minerIds } }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Échec');
      toast('success', enabled ? t('Réglage auto programmé.', 'Auto-tune scheduled.') : t('Programmation retirée.', 'Schedule removed.'));
      await refetch();
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Échec');
    } finally {
      setBusy(false);
    }
  };

  const freqLabel = (days: number) => (days === 30 ? t('chaque mois', 'every month') : days === 90 ? t('chaque trimestre', 'every quarter') : t('une fois', 'once'));
  return (
    <div className="flex flex-wrap items-center gap-2 mt-3 text-[12px] text-slate-400">
      <span>{t('Ou programmer la nuit, à', 'Or schedule at night, at')}</span>
      <select value={hour} onChange={(event) => setHour(Number(event.target.value))} className="focus-ring bg-obsidian-950 border border-white/10 rounded px-2 py-1 text-slate-200" aria-label={t('Heure', 'Hour')}>
        {[0, 1, 2, 3, 4, 5, 22, 23].map((h) => <option key={h} value={h} style={{ background: 'var(--background-elevated)' }}>{h} h</option>)}
      </select>
      <select value={everyDays} onChange={(event) => setEveryDays(Number(event.target.value) as 0 | 30 | 90)} className="focus-ring bg-obsidian-950 border border-white/10 rounded px-2 py-1 text-slate-200" aria-label={t('Fréquence', 'Frequency')}>
        {[0, 30, 90].map((days) => <option key={days} value={days} style={{ background: 'var(--background-elevated)' }}>{freqLabel(days)}</option>)}
      </select>
      <span className="text-slate-500">{minerIds.length ? t(`${minerIds.length} mineur(s) cochés`, `${minerIds.length} ticked miner(s)`) : t('tous les mineurs reconnus', 'all recognised miners')}</span>
      <button type="button" disabled={busy} onClick={() => void save(true)} className="focus-ring px-3 py-1 rounded-lg border border-white/10 text-slate-300 hover:bg-white/[0.04] disabled:opacity-50">
        {t('Programmer', 'Schedule')}
      </button>
      {schedule?.enabled && (
        <>
          <span className="text-emerald-300">
            {t(`Programmé : ${schedule.hour} h, ${freqLabel(schedule.everyDays)}`, `Scheduled: ${schedule.hour}:00, ${freqLabel(schedule.everyDays)}`)}
          </span>
          <button type="button" disabled={busy} onClick={() => void save(false)} className="focus-ring text-slate-500 hover:text-slate-200 underline-offset-2 hover:underline disabled:opacity-50">
            {t('retirer', 'remove')}
          </button>
        </>
      )}
    </div>
  );
}

/** Pourquoi un mineur ne peut pas être testé, ou null s'il le peut. */
export function autotuneBlocker(miner: AutotuneMiner, job: AutotuneJobView | undefined, t: Translate): string | null {
  const caps = miner.capabilities || [];
  if (!caps.includes('frequency') || !caps.includes('voltage')) return t('pas de réglage fréquence / tension', 'no frequency / voltage control');
  if (miner.managedBy === 'agent') return t('piloté par un agent', 'agent-managed');
  if (!detectMinerModel({ model: miner.model, chipType: miner.chipType })) return t('modèle non reconnu', 'unknown model');
  if (!miner.online) return t('hors ligne', 'offline');
  if (job && ACTIVE_STATES.includes(job.state)) return t('test en cours', 'test running');
  return null;
}

export default function AutotunePanel({
  miners,
  nameOf,
  selected,
  onToggle,
  jobs,
  now,
  schedule = null,
  refetch,
}: {
  miners: AutotuneMiner[];
  nameOf: (miner: AutotuneMiner) => string;
  selected: Set<string>;
  onToggle: (id: string) => void;
  jobs: AutotuneJobView[];
  now: number;
  schedule?: AutotuneSchedule | null;
  refetch: () => Promise<unknown> | void;
}) {
  const t = useT();
  const { toast } = useToast();
  const [goal, setGoal] = useState<AutotuneGoal>('efficiency');
  const [limits, setLimits] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  const confirmDialog = useDialog<HTMLDivElement>(confirming);
  const [busy, setBusy] = useState(false);

  const jobByMiner = useMemo(() => new Map(jobs.map((job) => [job.minerId, job])), [jobs]);
  const rows = useMemo(() => miners
    .map((miner) => ({
      miner,
      spec: detectMinerModel({ model: miner.model, chipType: miner.chipType }),
      blocker: autotuneBlocker(miner, jobByMiner.get(miner.id), t),
    }))
    // Les mineurs qu'on peut tester d'abord.
    .sort((a, b) => Number(Boolean(a.blocker)) - Number(Boolean(b.blocker))), [miners, jobByMiner, t]);
  const chosen = rows.filter((row) => !row.blocker && row.spec && selected.has(row.miner.id));
  const longest = Math.max(0, ...chosen.map((row) => autotuneEstimateMinutes(row.spec as MinerModelSpec, goal)));

  const limitOf = (minerId: string, spec: MinerModelSpec) => {
    const typed = Number(limits[minerId]);
    return Number.isFinite(typed) && typed > 0 ? Math.min(spec.powerCeilingW, typed) : spec.powerLimitW;
  };

  const start = async () => {
    setConfirming(false);
    setBusy(true);
    try {
      const powerLimitW: Record<string, number> = {};
      for (const row of chosen) powerLimitW[row.miner.id] = limitOf(row.miner.id, row.spec as MinerModelSpec);
      const res = await fetch('/api/overclock/autotune', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start', goal, minerIds: chosen.map((row) => row.miner.id), powerLimitW }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Échec');
      const results: Array<{ ok: boolean; error?: string }> = json.results || [];
      const failed = results.filter((r) => !r.ok);
      if (failed.length) toast('warning', `${t('Test lancé', 'Test started')} : ${results.length - failed.length} OK, ${failed.length} ${t('refusé(s)', 'refused')} — ${failed[0].error}`);
      else toast('success', t(`Test lancé sur ${results.length} mineur(s).`, `Test started on ${results.length} miner(s).`));
      await refetch();
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('Lancement impossible', 'Could not start'));
    } finally {
      setBusy(false);
    }
  };

  const active = jobs.filter((job) => ACTIVE_STATES.includes(job.state));
  const finished = jobs.filter((job) => !ACTIVE_STATES.includes(job.state));
  // Resultats a appliquer : un meilleur point qui n'est pas le reglage actuel.
  const applicable = finished.filter((job) => job.state === 'done' && job.best && !job.best.isOriginal);
  const [confirmAll, setConfirmAll] = useState(false);
  const armConfirmAll = () => {
    setConfirmAll(true);
    setTimeout(() => setConfirmAll(false), 4000);
  };
  const applyAll = async () => {
    setConfirmAll(false);
    setBusy(true);
    let ok = 0;
    for (const job of applicable) {
      if (!job.best) continue;
      try {
        const res = await fetch('/api/overclock/apply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ minerIds: [job.minerId], custom: { freqMHz: job.best.freqMHz, coreVoltageMV: job.best.applyVoltageMV } }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && (json.results || [])[0]?.ok) ok += 1;
      } catch { /* compte comme un echec */ }
    }
    setBusy(false);
    toast(ok === applicable.length ? 'success' : 'warning', t(`${ok}/${applicable.length} réglages appliqués.`, `${ok}/${applicable.length} settings applied.`));
  };

  return (
    <section id="reglage-auto" className="nova-glass rounded-2xl p-6 scroll-mt-20">
      <div className="flex items-center gap-2 mb-1">
        <FlaskConical className="w-[18px] h-[18px] text-btc-500" />
        <h3 className="text-sm font-semibold text-slate-200">{t('Réglage auto : trouver le meilleur point de chaque machine', 'Auto-tune: find each machine’s best point')}</h3>
      </div>
      <p className="text-[12.5px] text-slate-400 leading-relaxed mb-4 max-w-3xl">
        {t(
          'Le test essaie des réglages pas à pas (25 MHz, 20 mV), mesure chacun 6 minutes, et s’arrête dès que la puce chauffe trop ou que l’alimentation approche sa limite. À la fin, le mineur revient à son réglage de départ ; tu choisis ensuite d’appliquer le meilleur point.',
          'The test tries settings step by step (25 MHz, 20 mV), measures each for 6 minutes, and stops as soon as the chip runs too hot or the supply nears its limit. At the end, the miner returns to its original settings; you then choose whether to apply the best point.',
        )}
      </p>

      {/* Objectif */}
      <div className="grid sm:grid-cols-3 gap-2 mb-4">
        {AUTOTUNE_GOALS.map((id) => {
          const meta = GOAL_META[id];
          const on = goal === id;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={on}
              onClick={() => setGoal(id)}
              className={`focus-ring text-left rounded-xl border p-3 transition-colors ${on ? 'border-btc-500/40 bg-btc-500/[0.07] ring-1 ring-btc-500/30' : 'border-white/5 bg-white/[0.02] hover:bg-white/[0.04]'}`}
            >
              <div className={`text-[13px] font-semibold mb-0.5 ${on ? 'text-btc-400' : 'text-slate-200'}`}>{t(meta.fr, meta.en)}</div>
              <p className="text-[11.5px] text-slate-500 leading-snug">{t(meta.descFr, meta.descEn)}</p>
            </button>
          );
        })}
      </div>

      {/* Mineurs */}
      {rows.length === 0 ? (
        <div className="text-sm text-slate-500 py-6 text-center border border-dashed border-white/10 rounded-xl">
          {t('Aucun mineur réglable en fréquence et tension.', 'No miner with frequency and voltage control.')}
        </div>
      ) : (
        <div className="rounded-xl border border-white/5 divide-y divide-white/5 mb-4">
          {rows.map(({ miner, spec, blocker }) => {
            const checked = !blocker && selected.has(miner.id);
            return (
              <div key={miner.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 ${blocker ? 'opacity-60' : 'hover:bg-white/[0.02]'}`}>
                <label className={`flex min-w-0 flex-1 items-center gap-3 ${blocker ? '' : 'cursor-pointer'}`}>
                  <input
                    type="checkbox"
                    disabled={Boolean(blocker)}
                    checked={checked}
                    onChange={() => onToggle(miner.id)}
                    className="accent-btc-500 w-3.5 h-3.5"
                  />
                  <span className="min-w-0">
                    <span className="text-[13px] text-slate-200">{nameOf(miner)}</span>
                    <span className="text-[11.5px] text-slate-500 ml-2">{spec ? spec.label : miner.model || '—'}</span>
                  </span>
                </label>
                {blocker ? (
                  <span className="text-[11.5px] text-slate-500">{blocker}</span>
                ) : spec && (
                  <>
                    <span className="text-[11.5px] text-slate-500">{durationLabel(autotuneEstimateMinutes(spec, goal))}</span>
                    <span className="inline-flex items-center gap-1 text-[11.5px] text-slate-400" title={t(spec.powerNote, spec.powerNoteEn)}>
                      {t('max', 'max')}
                      <input
                        type="number"
                        min={5}
                        max={spec.powerCeilingW}
                        value={limits[miner.id] ?? String(spec.powerLimitW)}
                        onChange={(event) => setLimits((prev) => ({ ...prev, [miner.id]: event.target.value }))}
                        className="focus-ring w-14 bg-obsidian-950 border border-white/10 rounded px-1.5 py-0.5 text-right font-mono text-[12px] text-slate-200"
                        aria-label={t(`Puissance max de ${miner.name}, en watts`, `Max power of ${miner.name}, in watts`)}
                      />
                      W
                    </span>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 mb-2">
        <button
          type="button"
          disabled={busy || chosen.length === 0}
          onClick={() => setConfirming(true)}
          className="focus-ring inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold bg-btc-500/15 text-btc-400 border border-btc-500/30 hover:bg-btc-500/25 transition-colors disabled:opacity-40"
        >
          <Play className="w-4 h-4" />
          {chosen.length
            ? t(`Lancer le test sur ${chosen.length} mineur(s)`, `Start the test on ${chosen.length} miner(s)`)
            : t('Coche un mineur à tester', 'Tick a miner to test')}
        </button>
        {chosen.length > 0 && (
          <span className="text-[12px] text-slate-500">
            {t('Durée', 'Duration')} {durationLabel(longest)}{chosen.length > 1 ? t(', les mineurs en parallèle', ', miners in parallel') : ''}
          </span>
        )}
      </div>
      <p className="flex items-start gap-2 text-[11.5px] text-slate-500 leading-relaxed max-w-3xl">
        <ShieldCheck className="w-3.5 h-3.5 mt-0.5 shrink-0 text-emerald-400" />
        {t(
          'Pendant le test : arrêt immédiat au-delà de 65 °C sur la puce (70 °C pour le THOR) ou 80 °C sur le régulateur, ou de la puissance max. Le planning d’overclock, la veille programmée et le redémarrage auto laissent ce mineur tranquille ; la surchauffe reste surveillée.',
          'During the test: immediate stop above 65 °C on the chip (70 °C for the THOR) or 80 °C on the regulator, or above the max power. The overclock schedule, scheduled idle and auto-reboot leave this miner alone; overheating is still watched.',
        )}
      </p>

      <ScheduleRow goal={goal} minerIds={chosen.map((row) => row.miner.id)} schedule={schedule} refetch={refetch} />

      {/* Plusieurs resultats prets (un test de nuit, par exemple) : un seul clic. */}
      {applicable.length >= 2 && (
        <div className="mt-5 flex flex-wrap items-center gap-3 rounded-lg border border-emerald-400/20 bg-emerald-400/[0.04] px-3 py-2.5">
          <span className="text-[12.5px] text-slate-300">
            {t(`${applicable.length} meilleurs réglages prêts.`, `${applicable.length} best settings ready.`)}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => (confirmAll ? void applyAll() : armConfirmAll())}
            className="focus-ring inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-semibold bg-emerald-400/10 text-emerald-300 border border-emerald-400/30 hover:bg-emerald-400/20 disabled:opacity-50"
          >
            <Check className="w-3.5 h-3.5" />
            {confirmAll ? t('Confirmer ?', 'Confirm?') : t(`Appliquer les ${applicable.length}`, `Apply all ${applicable.length}`)}
          </button>
        </div>
      )}

      {(active.length > 0 || finished.length > 0) && (
        <div className="mt-5 space-y-3">
          {[...active, ...finished].map((job) => (
            <AutotuneJobCard key={job.minerId} job={job} now={now} refetch={refetch} />
          ))}
        </div>
      )}

      {confirming && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" data-modal-overlay onClick={() => setConfirming(false)}>
          <div className="absolute inset-0 bg-obsidian-950/70 backdrop-blur-sm" />
          <div
            ref={confirmDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="autotune-confirm-title"
            tabIndex={-1}
            className="relative w-full max-w-lg nova-glass rounded-2xl p-6 focus:outline-none"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center gap-2 mb-2">
              <FlaskConical className="w-5 h-5 text-btc-500" />
              <h3 id="autotune-confirm-title" className="text-base font-semibold text-slate-100">{t('Lancer le réglage auto', 'Start auto-tune')}</h3>
              <button type="button" onClick={() => setConfirming(false)} className="ml-auto p-1 text-slate-500 hover:text-slate-200" aria-label={t('Fermer', 'Close')}><X className="w-4 h-4" /></button>
            </div>
            <p className="text-[13px] text-slate-400 mb-3 leading-relaxed">
              {t(
                `Objectif ${GOAL_META[goal].fr.toLowerCase()}, ${durationLabel(longest)}. Pendant ce temps, chaque mineur passe par des réglages d’essai, parfois plus bas que d’habitude : son hashrate varie. Il revient ensuite à son réglage de départ.`,
                `${GOAL_META[goal].en} goal, ${durationLabel(longest)}. Meanwhile each miner goes through test settings, sometimes lower than usual: its hashrate varies. It then returns to its original settings.`,
              )}
            </p>
            <div className="max-h-48 overflow-y-auto rounded-lg border border-white/5 divide-y divide-white/5 mb-4">
              {chosen.map(({ miner, spec }) => (
                <div key={miner.id} className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]">
                  <span className="text-slate-300 truncate">{nameOf(miner)} · {(spec as MinerModelSpec).label}</span>
                  <span className="font-mono text-slate-400 shrink-0">{t('max', 'max')} {limitOf(miner.id, spec as MinerModelSpec)} W</span>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirming(false)} className="focus-ring px-4 py-2 rounded-lg text-sm text-slate-300 border border-white/10 hover:bg-white/[0.04]">{t('Annuler', 'Cancel')}</button>
              <button type="button" onClick={() => void start()} className="focus-ring px-4 py-2 rounded-lg text-sm font-semibold bg-btc-500/20 text-btc-300 border border-btc-500/40 hover:bg-btc-500/30">{t('Lancer', 'Start')}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function PointLine({ point, t }: { point: AutotunePoint; t: Translate }) {
  return (
    <span className="font-mono">
      {fmtHash(point.hashrateTHs)} · {point.powerW.toFixed(1)} W · {point.jth ? `${point.jth.toFixed(1)} J/TH` : '—'} · {Math.round(point.asicC)} °C
      {point.errorPct !== undefined && <span className="text-slate-500"> · {t('erreurs', 'errors')} {point.errorPct.toFixed(1)} %</span>}
    </span>
  );
}

function AutotuneJobCard({ job, now, refetch }: { job: AutotuneJobView; now: number; refetch: () => Promise<unknown> | void }) {
  const t = useT();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const spec = MINER_MODELS[job.modelId];
  const running = ACTIVE_STATES.includes(job.state);
  const [stateFr, stateEn] = STATE_LABEL[job.state];
  const progress = Math.min(running ? 95 : 100, Math.round((job.points.length / Math.max(1, job.estimateSteps)) * 100));
  const minutesLeft = job.phaseEndsAt && now ? Math.max(0, Math.ceil((job.phaseEndsAt - now) / 60_000)) : null;

  const post = async (body: Record<string, unknown>, success: string) => {
    setBusy(true);
    try {
      const res = await fetch('/api/overclock/autotune', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, minerId: job.minerId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Échec');
      toast('success', success);
      await refetch();
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Échec');
    } finally {
      setBusy(false);
    }
  };

  const applyBest = async () => {
    if (!job.best) return;
    setBusy(true);
    try {
      const res = await fetch('/api/overclock/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minerIds: [job.minerId], custom: { freqMHz: job.best.freqMHz, coreVoltageMV: job.best.applyVoltageMV } }),
      });
      const json = await res.json().catch(() => ({}));
      const result = (json.results || [])[0];
      if (!res.ok || (result && !result.ok)) throw new Error(result?.error || json.error || 'Échec');
      toast('success', `${job.minerName} → ${job.best.freqMHz} MHz / ${job.best.applyVoltageMV} mV`);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('Application échouée', 'Apply failed'));
    } finally {
      setBusy(false);
    }
  };

  const base = job.baseline;
  const best = job.best;

  return (
    <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-2">
        <span className="text-[13.5px] font-semibold text-slate-100">{job.minerName}</span>
        <span className="text-[11.5px] text-slate-500">{spec.label} · {t(GOAL_META[job.goal].fr, GOAL_META[job.goal].en)} · {t('max', 'max')} {job.powerLimitW} W</span>
        <span className={`ml-auto text-[11.5px] font-semibold px-2 py-0.5 rounded-md border ${
          running ? 'border-btc-500/30 text-btc-400 bg-btc-500/[0.07]'
            : job.state === 'done' ? 'border-emerald-400/30 text-emerald-300 bg-emerald-400/[0.06]'
              : 'border-white/10 text-slate-400'
        }`}>
          {t(stateFr, stateEn)}
        </span>
      </div>

      {running && (
        <div className="space-y-2 mb-2">
          <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full bg-btc-500/70" style={{ width: `${progress}%` }} />
          </div>
          <div className="text-[12px] text-slate-400">
            {job.state === 'baseline'
              ? t('Mesure du réglage actuel', 'Measuring the current settings')
              : job.target
                ? t(`Point ${job.points.length + 1} sur ≈ ${job.estimateSteps} : ${job.target.freqMHz} MHz / ${job.target.coreVoltageMV} mV`, `Point ${job.points.length + 1} of ≈ ${job.estimateSteps}: ${job.target.freqMHz} MHz / ${job.target.coreVoltageMV} mV`)
                : t('Remise du réglage de départ', 'Restoring the original settings')}
            {minutesLeft !== null && <span className="text-slate-500"> · {t(`encore ${minutesLeft} min`, `${minutesLeft} min left`)}</span>}
            {job.offlineSince && <span className="text-amber-300"> · {t('mineur injoignable', 'miner unreachable')}</span>}
          </div>
          {job.live && (
            <div className="text-[12px] text-slate-500 font-mono">
              {t('en direct', 'live')} : {fmtHash(job.live.hashrateTHs)} · {job.live.powerW.toFixed(1)} W · {Math.round(job.live.asicC)} °C
              {job.live.vrC ? ` · VR ${Math.round(job.live.vrC)} °C` : ''}
            </div>
          )}
        </div>
      )}

      {job.reason && (
        <p className={`flex items-start gap-2 text-[12px] leading-relaxed mb-2 ${job.restoreFailed ? 'text-rose-300' : 'text-slate-400'}`}>
          {job.restoreFailed && <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />}
          {t(job.reason, job.reasonEn || job.reason)}
        </p>
      )}

      {!running && best && (
        <div className="rounded-lg border border-emerald-400/20 bg-emerald-400/[0.04] px-3 py-2.5 mb-2 text-[12.5px] text-slate-300 space-y-1">
          {best.isOriginal ? (
            <div>{t('Ton réglage actuel reste le meilleur pour cet objectif : rien à changer.', 'Your current settings remain the best for this goal: nothing to change.')}</div>
          ) : (
            <>
              <div>
                <span className="text-slate-400">{t('Meilleur point', 'Best point')} : </span>
                <span className="font-semibold text-emerald-300">{best.freqMHz} MHz / {best.applyVoltageMV} mV</span>
                {best.applyVoltageMV !== best.coreVoltageMV && (
                  <span className="text-slate-500"> {t(`(tenu à ${best.coreVoltageMV} mV, +${best.applyVoltageMV - best.coreVoltageMV} mV de marge)`, `(held at ${best.coreVoltageMV} mV, +${best.applyVoltageMV - best.coreVoltageMV} mV margin)`)}</span>
                )}
              </div>
              <div className="text-slate-300"><PointLine point={best} t={t} /></div>
              {base && (
                <div className="text-slate-500">
                  {t('Départ', 'Before')} {base.freqMHz}/{base.coreVoltageMV} : <PointLine point={base} t={t} />
                  {base.jth > 0 && best.jth > 0 && (
                    <span className="block mt-0.5 text-slate-400">
                      {t('Écart', 'Change')} : {signed(pct(base.jth, best.jth))} J/TH · {signed(pct(base.hashrateTHs, best.hashrateTHs))} {t('de hashrate', 'hashrate')} · {signed(pct(base.powerW, best.powerW))} {t('de watts', 'watts')}
                    </span>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {(job.points.length > 0 || base) && <AutotuneChart job={job} t={t} />}

      <div className="flex flex-wrap items-center gap-2 mt-3">
        {running && job.state !== 'restoring' && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void post({ action: 'cancel' }, t('Test annulé : retour au réglage de départ.', 'Test cancelled: back to the original settings.'))}
            className="focus-ring inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] text-slate-300 border border-white/10 hover:bg-white/[0.04] disabled:opacity-50"
          >
            <X className="w-3.5 h-3.5" /> {t('Annuler le test', 'Cancel the test')}
          </button>
        )}
        {!running && best && !best.isOriginal && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void applyBest()}
            className="focus-ring inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-semibold bg-emerald-400/10 text-emerald-300 border border-emerald-400/30 hover:bg-emerald-400/20 disabled:opacity-50"
          >
            <Check className="w-3.5 h-3.5" /> {t('Appliquer ce réglage', 'Apply these settings')}
          </button>
        )}
        {!running && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void post({ action: 'dismiss' }, t('Résultat effacé.', 'Result cleared.'))}
            className="focus-ring inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] text-slate-400 border border-white/10 hover:bg-white/[0.04] disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" /> {t('Effacer', 'Clear')}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Nuage des points mesurés : hashrate en abscisse, J/TH en ordonnée (plus bas
 * = plus efficace). Le point retenu est cerclé.
 */
function AutotuneChart({ job, t }: { job: AutotuneJobView; t: Translate }) {
  const marks = [
    ...(job.baseline ? [{ point: job.baseline, kind: 'baseline' as const }] : []),
    ...job.points.map((point) => ({ point, kind: point.status })),
  ].filter(({ point }) => point.hashrateTHs > 0 && point.jth > 0);
  if (marks.length < 2) return null;

  // Dessin à peu près à l'échelle 1 sur ordinateur : le texte garde sa taille.
  const W = 540;
  const H = 190;
  const pad = { l: 44, r: 16, t: 24, b: 34 };
  const xs = marks.map((m) => m.point.hashrateTHs);
  const ys = marks.map((m) => m.point.jth);
  const xMin = Math.min(...xs) * 0.97;
  const xMax = Math.max(...xs) * 1.03;
  const yMin = Math.min(...ys) * 0.95;
  const yMax = Math.max(...ys) * 1.05;
  const x = (v: number) => pad.l + ((v - xMin) / (xMax - xMin || 1)) * (W - pad.l - pad.r);
  const y = (v: number) => H - pad.b - ((v - yMin) / (yMax - yMin || 1)) * (H - pad.t - pad.b);
  const ticks = (min: number, max: number) => [min, (min + max) / 2, max];
  const best = job.best;
  const tip = (point: AutotunePoint, label: string) =>
    `${point.freqMHz} MHz / ${point.coreVoltageMV} mV — ${label}\n${point.hashrateTHs.toFixed(2)} TH/s · ${point.powerW.toFixed(1)} W · ${point.jth.toFixed(1)} J/TH · ${Math.round(point.asicC)} °C`;

  return (
    <div className="mt-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-[540px] h-auto" role="img" aria-label={t('Points mesurés : hashrate et J/TH', 'Measured points: hashrate and J/TH')}>
        {ticks(yMin, yMax).map((v) => (
          <g key={`y${v}`}>
            <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} className="stroke-white/[0.06]" />
            <text x={pad.l - 6} y={y(v) + 3} textAnchor="end" className="fill-slate-500 text-[10px] font-mono">{v.toFixed(1)}</text>
          </g>
        ))}
        {ticks(xMin, xMax).map((v, i) => (
          <text key={`x${v}`} x={x(v)} y={H - pad.b + 14} textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'} className="fill-slate-500 text-[10px] font-mono">{v.toFixed(2)}</text>
        ))}
        <text x={W - pad.r} y={H - 3} textAnchor="end" className="fill-slate-500 text-[10px]">{t('hashrate, TH/s →', 'hashrate, TH/s →')}</text>
        <text x={pad.l} y={12} className="fill-slate-500 text-[10px]">{t('J/TH (plus bas = mieux)', 'J/TH (lower = better)')}</text>

        {marks.map(({ point, kind }, index) => {
          const cx = x(point.hashrateTHs);
          const cy = y(point.jth);
          const label = kind === 'baseline' ? t('départ', 'before') : t(...STATUS_LABEL[kind]);
          return (
            <g key={index}>
              <title>{tip(point, label)}</title>
              {/* Zone de survol plus grande que la marque. */}
              <circle cx={cx} cy={cy} r={9} className="fill-transparent" />
              {kind === 'baseline' && <rect x={cx - 4} y={cy - 4} width={8} height={8} transform={`rotate(45 ${cx} ${cy})`} className="fill-slate-300" />}
              {kind === 'stable' && <circle cx={cx} cy={cy} r={4} className="fill-btc-500 stroke-obsidian-950" strokeWidth={2} />}
              {kind === 'unstable' && <circle cx={cx} cy={cy} r={3.5} className="fill-none stroke-slate-500" strokeWidth={1.5} />}
              {(kind === 'hot' || kind === 'power') && (
                <path d={`M${cx - 4} ${cy - 4} L${cx + 4} ${cy + 4} M${cx + 4} ${cy - 4} L${cx - 4} ${cy + 4}`} className="stroke-rose-400" strokeWidth={2} />
              )}
            </g>
          );
        })}
        {best && !best.isOriginal && best.jth > 0 && (
          <circle cx={x(best.hashrateTHs)} cy={y(best.jth)} r={8} className="fill-none stroke-emerald-400" strokeWidth={2} />
        )}
      </svg>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500 mt-1">
        <span className="inline-flex items-center gap-1.5"><svg width="10" height="10" aria-hidden="true"><circle cx="5" cy="5" r="4" className="fill-btc-500" /></svg>{t('stable', 'stable')}</span>
        <span className="inline-flex items-center gap-1.5"><svg width="10" height="10" aria-hidden="true"><circle cx="5" cy="5" r="3.5" className="fill-none stroke-slate-500" strokeWidth="1.5" /></svg>{t('instable', 'unstable')}</span>
        <span className="inline-flex items-center gap-1.5"><svg width="10" height="10" aria-hidden="true"><path d="M1 1 L9 9 M9 1 L1 9" className="stroke-rose-400" strokeWidth="2" /></svg>{t('trop chaud ou trop gourmand', 'too hot or too much power')}</span>
        {job.baseline && <span className="inline-flex items-center gap-1.5"><svg width="10" height="10" aria-hidden="true"><rect x="2" y="2" width="6" height="6" transform="rotate(45 5 5)" className="fill-slate-300" /></svg>{t('départ', 'before')}</span>}
        {best && !best.isOriginal && <span className="inline-flex items-center gap-1.5"><svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="5" className="fill-none stroke-emerald-400" strokeWidth="2" /></svg>{t('retenu', 'chosen')}</span>}
      </div>
      <details className="mt-2">
        <summary className="cursor-pointer text-[11.5px] text-slate-500 hover:text-slate-300">{t(`Détail des ${job.points.length} points`, `All ${job.points.length} points`)}</summary>
        <div className="overflow-x-auto mt-2">
          <table className="w-full text-[11.5px] font-mono text-slate-400">
            <thead>
              <tr className="text-slate-500 text-left">
                <th className="font-normal py-1 pr-3">MHz</th>
                <th className="font-normal py-1 pr-3">mV</th>
                <th className="font-normal py-1 pr-3 text-right">TH/s</th>
                <th className="font-normal py-1 pr-3 text-right">W</th>
                <th className="font-normal py-1 pr-3 text-right">J/TH</th>
                <th className="font-normal py-1 pr-3 text-right">°C</th>
                <th className="font-normal py-1 pr-3 text-right">{t('attendu', 'expected')}</th>
                <th className="font-normal py-1 font-sans">{t('verdict', 'verdict')}</th>
              </tr>
            </thead>
            <tbody>
              {job.points.map((point, index) => (
                <tr key={index} className="border-t border-white/5">
                  <td className="py-1 pr-3">{point.freqMHz}</td>
                  <td className="py-1 pr-3">{point.coreVoltageMV}</td>
                  <td className="py-1 pr-3 text-right">{point.hashrateTHs.toFixed(2)}</td>
                  <td className="py-1 pr-3 text-right">{point.powerW.toFixed(1)}</td>
                  <td className="py-1 pr-3 text-right">{point.jth ? point.jth.toFixed(1) : '—'}</td>
                  <td className="py-1 pr-3 text-right">{Math.round(point.asicC)}</td>
                  <td className="py-1 pr-3 text-right">{point.ratio ? `${Math.round(point.ratio * 100)} %` : '—'}</td>
                  <td className={`py-1 font-sans ${point.status === 'stable' ? 'text-slate-300' : point.status === 'unstable' ? 'text-slate-500' : 'text-rose-300'}`}>{t(...STATUS_LABEL[point.status])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
