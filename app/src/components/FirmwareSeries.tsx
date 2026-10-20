/**
 * Mises a jour du firmware en serie, depuis le tableau de bord (voir
 * server/firmware-ota) : le bouton, puis la fenetre qui liste les mineurs a
 * mettre a jour (une seule confirmation pour toute la liste), et l'avancement,
 * un mineur apres l'autre, arret au premier echec. Firmwares derives et cartes
 * non reconnues n'y entrent pas.
 */
import { useCallback, useEffect, useState } from 'react';
import { ArrowUpCircle, CheckCircle2, HardDriveDownload, Loader2, MinusCircle, TriangleAlert, X } from 'lucide-react';
import { useLang, useT } from '@/lib/i18n';
import { useDialog } from '@/components/ui';
import { stepLabel } from '@/components/FirmwareUpdate';
import type { Msg, OtaPlan, OtaSeries, OtaSeriesItem } from '@/server/firmware-ota';

const API = '/api/miner/firmware-series';

type Candidate = { minerId: string; minerName: string; plan: OtaPlan };
type Translate = (fr: string, en: string) => string;

function useSay() {
  const { lang } = useLang();
  return useCallback((text: Msg | null | undefined) => (text ? (lang === 'fr' ? text.fr : text.en) : ''), [lang]);
}

/** La serie en cours (relue toutes les 1,5 s), ou la derniere (toutes les 30 s). */
export function useFirmwareSeries() {
  const [series, setSeries] = useState<OtaSeries | null>(null);
  const [tick, setTick] = useState(0);
  const running = Boolean(series && !series.finishedAt);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const res = await fetch(API).catch(() => null);
      const json = res?.ok ? await res.json().catch(() => null) : null;
      if (cancelled) return;
      if (json) setSeries(json.series ?? null);
      timer = setTimeout(load, running ? 1500 : 30_000);
    };
    void load();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [running, tick]);

  const refresh = useCallback(() => setTick((value) => value + 1), []);
  return { series, running, refresh };
}

export type FirmwareSeriesState = ReturnType<typeof useFirmwareSeries>;

/** Visible a partir de deux mineurs a mettre a jour, et pendant une serie. */
export function FirmwareSeriesButton({ state, available, onOpen }: { state: FirmwareSeriesState; available: number; onOpen: () => void }) {
  const t = useT();
  if (!state.running && available < 2) return null;
  const items = state.series?.items ?? [];
  const finished = items.filter((item) => item.status === 'done' || item.status === 'error').length;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="focus-ring inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border bg-sky-400/10 border-sky-400/30 text-sky-300 hover:bg-sky-400/20 transition-colors text-xs font-semibold"
      title={state.running ? t('Suivre la série de mises à jour', 'Follow the series of updates') : t('Mettre à jour plusieurs mineurs, l’un après l’autre', 'Update several miners, one after the other')}
    >
      {state.running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowUpCircle className="w-3.5 h-3.5" />}
      {state.running ? t(`Mises à jour ${finished}/${items.length}`, `Updates ${finished}/${items.length}`) : t(`Mettre à jour (${available})`, `Update (${available})`)}
    </button>
  );
}

export function FirmwareSeriesDialog({ state, onClose }: { state: FirmwareSeriesState; onClose: () => void }) {
  const t = useT();
  const ref = useDialog<HTMLDivElement>(true);
  const [mode, setMode] = useState<'pick' | 'progress'>(() => (state.running ? 'progress' : 'pick'));

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-3 sm:p-4" data-modal-overlay onClick={onClose}>
      <div className="absolute inset-0 bg-obsidian-950/70 backdrop-blur-sm" />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="firmware-series-title"
        tabIndex={-1}
        className="relative w-full max-w-xl max-h-[calc(100dvh-1.5rem)] overflow-y-auto nova-glass rounded-2xl p-5 sm:p-6 focus:outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start gap-2 mb-1">
          <HardDriveDownload className="w-5 h-5 mt-0.5 text-btc-500 shrink-0" />
          <div className="min-w-0">
            <h3 id="firmware-series-title" className="text-base font-semibold text-slate-100">{t('Mises à jour en série', 'Series of updates')}</h3>
            <p className="text-[12.5px] text-slate-500">{t('Un mineur après l’autre ; la série s’arrête au premier échec.', 'One miner after the other; the series stops at the first failure.')}</p>
          </div>
          <button type="button" onClick={onClose} className="focus-ring ml-auto p-1 text-slate-500 hover:text-slate-200" aria-label={t('Fermer', 'Close')}>
            <X className="w-4 h-4" />
          </button>
        </div>
        {mode === 'pick'
          ? <PickView onClose={onClose} onStarted={() => { setMode('progress'); state.refresh(); }} />
          : <ProgressView state={state} onClose={onClose} />}
      </div>
    </div>
  );
}

const isEligible = (candidate: Candidate) => candidate.plan.ok && !candidate.plan.fork;

/** Pourquoi un mineur n'entre pas dans la serie, en une ligne. */
function whyNot(candidate: Candidate, t: Translate, say: (text: Msg | null | undefined) => string): string {
  const { plan } = candidate;
  if (plan.fork) return t('firmware dérivé : à remplacer depuis sa fiche, sur choix explicite', 'derived firmware: replace it from its page, by explicit choice');
  if (plan.retiredBoard) {
    return t(`carte ${plan.retiredBoard.board} : ${plan.retiredBoard.lastVersion} est sa dernière version`, `board ${plan.retiredBoard.board}: ${plan.retiredBoard.lastVersion} is its last version`);
  }
  return say(plan.reason) || t('mise à jour impossible', 'update not possible');
}

function PickView({ onClose, onStarted }: { onClose: () => void; onStarted: () => void }) {
  const t = useT();
  const say = useSay();
  const [data, setData] = useState<{ candidates: Candidate[]; selected: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<Msg | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(`${API}?plans=1`);
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setError(json.error || `HTTP ${res.status}`);
          return;
        }
        const candidates: Candidate[] = json.candidates ?? [];
        // Tous les mineurs eligibles sont coches : on decoche ceux qu'on garde pour plus tard.
        setData({ candidates, selected: candidates.filter(isEligible).map((candidate) => candidate.minerId) });
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) {
    return (
      <div className="pt-3 grid gap-4">
        <p className="text-[13px] text-rose-300">{error}</p>
        <div className="flex justify-end"><button type="button" onClick={onClose} className="btn-secondary focus-ring">{t('Fermer', 'Close')}</button></div>
      </div>
    );
  }
  if (!data) {
    return (
      <p className="flex items-center gap-2 py-6 text-[13px] text-slate-400" role="status">
        <Loader2 className="w-4 h-4 animate-spin" /> {t('Lecture des mineurs et des versions publiées…', 'Reading the miners and published versions…')}
      </p>
    );
  }

  const eligible = data.candidates.filter(isEligible);
  const others = data.candidates.filter((candidate) => !isEligible(candidate) && !candidate.plan.upToDate);
  const upToDate = data.candidates.filter((candidate) => candidate.plan.upToDate).length;
  // Dans l'ordre de la liste : c'est l'ordre des envois.
  const chosen = eligible.filter((candidate) => data.selected.includes(candidate.minerId));
  const toggle = (minerId: string) => setData((current) => current && ({
    ...current,
    selected: current.selected.includes(minerId) ? current.selected.filter((id) => id !== minerId) : [...current.selected, minerId],
  }));

  const start = async () => {
    if (!chosen.length || starting) return;
    setStarting(true);
    setStartError(null);
    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: chosen.map((candidate) => ({ minerId: candidate.minerId, current: candidate.plan.current, target: candidate.plan.target })) }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        onStarted();
        return;
      }
      setStartError({ fr: json.error || `Lancement impossible (HTTP ${res.status}).`, en: json.errorEn || json.error || `Could not start (HTTP ${res.status}).` });
    } catch {
      setStartError({ fr: 'Le serveur ne répond pas.', en: 'The server does not answer.' });
    }
    setStarting(false);
  };

  return (
    <div className="pt-3 grid gap-4">
      {eligible.length === 0 ? (
        <p className="text-[13px] text-slate-300">{t('Aucun mineur à mettre à jour en série.', 'No miner to update in a series.')}</p>
      ) : (
        <ul className="grid gap-1 rounded-xl border border-white/10 bg-white/[0.02] p-1.5">
          {eligible.map((candidate) => (
            <li key={candidate.minerId}>
              <label className="flex items-start gap-2.5 rounded-lg px-2 py-2 cursor-pointer hover:bg-white/[0.03]">
                <input
                  type="checkbox"
                  checked={data.selected.includes(candidate.minerId)}
                  onChange={() => toggle(candidate.minerId)}
                  className="mt-0.5 w-4 h-4 accent-btc-500 shrink-0"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-[13.5px] font-medium text-slate-100">{candidate.minerName}</span>
                    <span className="text-[12px] text-slate-500">{candidate.plan.board}</span>
                  </span>
                  <span className="block font-mono text-[12.5px] text-slate-300 break-all">
                    {candidate.plan.current} → <span className="text-btc-300">{candidate.plan.target}</span>
                    {candidate.plan.kind === 'test' && <span className="font-sans text-[11.5px] text-amber-300"> · {t('version de test', 'test build')}</span>}
                  </span>
                  <span className="block text-[11.5px] text-slate-500 break-all">{(candidate.plan.files ?? []).map((file) => file.name).join(t(' puis ', ' then '))}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}

      {others.length > 0 && (
        <div className="text-[12.5px] text-slate-500 leading-relaxed">
          <div className="text-slate-400 mb-1">{t('Pas dans la série :', 'Not in the series:')}</div>
          <ul className="grid gap-1">
            {others.map((candidate) => (
              <li key={candidate.minerId}><span className="text-slate-300">{candidate.minerName}</span> — {whyNot(candidate, t, say)}</li>
            ))}
          </ul>
        </div>
      )}
      {upToDate > 0 && <p className="text-[12px] text-slate-500">{t(`Déjà à jour : ${upToDate}.`, `Already up to date: ${upToDate}.`)}</p>}

      <p className="text-[12.5px] text-slate-400 leading-relaxed">
        {t(
          'Dans cet ordre, un mineur après l’autre : chacun arrête de miner 1 à 3 minutes. Si une mise à jour échoue, la série s’arrête et les mineurs suivants ne sont pas touchés.',
          'In this order, one miner after the other: each stops mining for 1 to 3 minutes. If an update fails, the series stops and the following miners are not touched.',
        )}
      </p>
      {startError && <p role="alert" className="text-[13px] text-rose-300 leading-relaxed">{say(startError)}</p>}

      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onClose} className="btn-secondary focus-ring">{t('Annuler', 'Cancel')}</button>
        <button type="button" onClick={() => void start()} disabled={!chosen.length || starting} className="btn-primary focus-ring disabled:opacity-50">
          {starting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowUpCircle className="w-4 h-4" />}
          {chosen.length === 1 ? t('Mettre à jour ce mineur', 'Update this miner') : t(`Mettre à jour les ${chosen.length}`, `Update all ${chosen.length}`)}
        </button>
      </div>
    </div>
  );
}

function ProgressView({ state, onClose }: { state: FirmwareSeriesState; onClose: () => void }) {
  const t = useT();
  const series = state.series;
  if (!series) {
    return (
      <p className="flex items-center gap-2 py-6 text-[13px] text-slate-400" role="status">
        <Loader2 className="w-4 h-4 animate-spin" /> {t('Lancement…', 'Starting…')}
      </p>
    );
  }
  const total = series.items.length;
  const done = series.items.filter((item) => item.status === 'done').length;
  const finished = Boolean(series.finishedAt);

  return (
    <div className="pt-3 grid gap-4">
      <p role="status" className={`text-[13.5px] leading-relaxed ${finished ? (series.stoppedBy ? 'text-rose-300' : 'text-emerald-300') : 'text-slate-200'}`}>
        {!finished
          ? t(`${done} sur ${total} à jour…`, `${done} of ${total} updated…`)
          : series.stoppedBy
            ? t(`Série arrêtée : échec sur ${series.stoppedBy}. Les mineurs suivants n’ont pas été touchés.`, `Series stopped: ${series.stoppedBy} failed. The following miners were not touched.`)
            : t(`Série terminée : ${done} mineur${done > 1 ? 's' : ''} à jour.`, `Series done: ${done} miner${done > 1 ? 's' : ''} updated.`)}
      </p>
      <ol className="grid gap-2" aria-live="polite">
        {series.items.map((item) => <SeriesRow key={item.minerId} item={item} />)}
      </ol>
      {!finished && (
        <p className="text-[12.5px] text-slate-500 leading-relaxed">
          {t('Tu peux fermer cette fenêtre : la série continue sur le serveur. Ne débranche pas les mineurs.', 'You can close this window: the series keeps running on the server. Do not unplug the miners.')}
        </p>
      )}
      <div className="flex justify-end">
        <button type="button" onClick={onClose} className={finished ? 'btn-primary focus-ring' : 'btn-secondary focus-ring'}>{t('Fermer', 'Close')}</button>
      </div>
    </div>
  );
}

function SeriesRow({ item }: { item: OtaSeriesItem }) {
  const t = useT();
  const say = useSay();
  const pct = item.progress !== undefined ? Math.round(item.progress * 100) : null;
  const icon = item.status === 'done'
    ? <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-400" />
    : item.status === 'error'
      ? <TriangleAlert className="w-4 h-4 mt-0.5 shrink-0 text-rose-400" />
      : item.status === 'running'
        ? <Loader2 className="w-4 h-4 mt-0.5 shrink-0 animate-spin text-btc-400" />
        : item.status === 'skipped'
          ? <MinusCircle className="w-4 h-4 mt-0.5 shrink-0 text-slate-500" />
          : <span className="w-4 h-4 mt-0.5 shrink-0 rounded-full border border-white/15" />;
  const detail = item.status === 'running'
    ? (item.step ? `${stepLabel(item.step, item.files ?? [], t)}${pct !== null ? ` · ${pct} %` : ''}` : t('Démarrage…', 'Starting…'))
    : item.status === 'pending'
      ? t('En attente.', 'Waiting.')
      : item.status === 'skipped'
        ? t('Non lancé : la série s’est arrêtée avant.', 'Not started: the series stopped before.')
        : say(item.result);

  return (
    <li className="flex items-start gap-2.5 rounded-lg border border-white/5 bg-white/[0.015] px-3 py-2">
      {icon}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-[13.5px] font-medium text-slate-100">{item.minerName}</span>
          <span className="font-mono text-[12px] text-slate-400 break-all">{item.from} → {item.to}</span>
        </div>
        <div className={`text-[12.5px] leading-relaxed break-words ${item.status === 'error' ? 'text-rose-300' : 'text-slate-400'}`}>{detail}</div>
        {item.status === 'running' && pct !== null && (
          <div className="mt-1.5 h-1.5 rounded-full bg-white/[0.06] overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <div className="h-full bg-btc-500 transition-[width] duration-500" style={{ width: `${pct}%` }} />
          </div>
        )}
      </div>
    </li>
  );
}
