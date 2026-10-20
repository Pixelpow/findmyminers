/**
 * Mise a jour du firmware depuis la fiche d'un mineur (voir server/firmware-ota) :
 * la section « Firmware » des reglages, le bouton de l'en-tete et la fenetre
 * de confirmation, qui montre le modele, la version actuelle et la version
 * cible avant tout envoi, puis l'avancement. Une seule mise a jour a la fois
 * dans la flotte ; un firmware derive (SerpentX…) n'est remplace que sur un
 * choix explicite.
 */
import { useCallback, useEffect, useState } from 'react';
import { ArrowUpCircle, CheckCircle2, ExternalLink, HardDriveDownload, Info, Loader2, RefreshCw, TriangleAlert, X } from 'lucide-react';
import { useLang, useT } from '@/lib/i18n';
import { SettingSection, useDialog } from '@/components/ui';
import type { FirmwareStatus } from '@/server/firmware-releases';
import type { Msg, OtaFileView, OtaJob, OtaPlan, OtaStep } from '@/server/firmware-ota';

const API = '/api/miner/firmware-update';

const isActive = (job: OtaJob | null | undefined): job is OtaJob => Boolean(job && job.step !== 'done' && job.step !== 'error');

function useSay() {
  const { lang } = useLang();
  return useCallback((text: Msg | null | undefined) => (text ? (lang === 'fr' ? text.fr : text.en) : ''), [lang]);
}

function useSize() {
  const { lang } = useLang();
  return (bytes: number) => `${(bytes / (1024 * 1024)).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US', { maximumFractionDigits: 1 })} ${lang === 'fr' ? 'Mo' : 'MB'}`;
}

/* ------------------------------------------------------------------ */
/*  Donnees                                                           */
/* ------------------------------------------------------------------ */

/**
 * Mise a jour de ce mineur et celle qui tourne dans la flotte : relues toutes
 * les 1,5 s pendant un envoi, toutes les 30 s sinon (sans toucher au mineur).
 */
export function useFirmwareJob(minerId: string) {
  const [state, setState] = useState<{ job: OtaJob | null; running: OtaJob | null }>({ job: null, running: null });
  const [tick, setTick] = useState(0);
  const active = isActive(state.job) || isActive(state.running);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const res = await fetch(`${API}?minerId=${encodeURIComponent(minerId)}&jobOnly=1`).catch(() => null);
      const json = res?.ok ? await res.json().catch(() => null) : null;
      if (cancelled) return;
      if (json) setState({ job: json.job ?? null, running: json.running ?? null });
      timer = setTimeout(load, active ? 1500 : 30_000);
    };
    void load();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [minerId, active, tick]);

  const refresh = useCallback(() => setTick((value) => value + 1), []);
  const busyElsewhere = isActive(state.running) && state.running.minerId !== minerId ? state.running : null;
  return { job: state.job, running: state.running, active: isActive(state.job), busyElsewhere, refresh };
}

export type FirmwareJobState = ReturnType<typeof useFirmwareJob>;

/** Plan relu (mineur et versions publiees) a chaque `reloadKey`. */
function useFirmwarePlan(minerId: string, reloadKey: string) {
  const [result, setResult] = useState<{ key: string; plan: OtaPlan | null; error: string | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(`${API}?minerId=${encodeURIComponent(minerId)}`);
        const json = await res.json().catch(() => ({}));
        if (!cancelled) setResult({ key: reloadKey, plan: res.ok ? json.plan ?? null : null, error: res.ok ? null : json.error || `HTTP ${res.status}` });
      } catch (error) {
        if (!cancelled) setResult({ key: reloadKey, plan: null, error: error instanceof Error ? error.message : String(error) });
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [minerId, reloadKey]);
  const fresh = result?.key === reloadKey;
  return { plan: fresh ? result.plan : null, error: fresh ? result.error : null, loading: !fresh };
}

/* ------------------------------------------------------------------ */
/*  Bouton de l'en-tete                                               */
/* ------------------------------------------------------------------ */

/** Visible quand une version plus recente est publiee, ou pendant l'envoi. */
export function FirmwareUpdateButton({ ota, status, onOpen }: { ota: FirmwareJobState; status?: FirmwareStatus; onOpen: () => void }) {
  const t = useT();
  const running = ota.active ? ota.job : null;
  if (!running && (!status || status.update === 'none')) return null;
  const pct = running?.progress !== undefined ? ` ${Math.round(running.progress * 100)} %` : '';
  return (
    <button
      type="button"
      onClick={onOpen}
      className="btn-secondary focus-ring"
      title={running ? t('Suivre la mise à jour en cours', 'Follow the running update') : t(`Installer ${status?.latest} sur ce mineur`, `Install ${status?.latest} on this miner`)}
    >
      {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowUpCircle className="w-4 h-4" />}
      {running ? t(`Mise à jour…${pct}`, `Updating…${pct}`) : t('Mettre à jour', 'Update')}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/*  Section « Firmware » des reglages                                 */
/* ------------------------------------------------------------------ */

export function FirmwareSection({ minerId, ota, onOpen }: { minerId: string; ota: FirmwareJobState; onOpen: () => void }) {
  const t = useT();
  const say = useSay();
  const [reloads, setReloads] = useState(0);
  // Relu apres chaque mise a jour terminee : la version a change.
  const { plan, error, loading } = useFirmwarePlan(minerId, `${reloads}:${ota.job?.finishedAt ?? ''}`);
  const job = ota.job;

  return (
    <SettingSection
      icon={HardDriveDownload}
      title={t('Firmware', 'Firmware')}
      description={t(
        'Version installée et dernière version publiée. La mise à jour passe par le réseau, un mineur à la fois, après vérification du fichier et de la carte.',
        'Installed version and latest published one. The update goes over the network, one miner at a time, after the file and the board are checked.',
      )}
      aside={(
        <button
          type="button"
          onClick={() => setReloads((value) => value + 1)}
          disabled={loading || ota.active}
          className="focus-ring inline-flex items-center gap-1 text-[12px] text-slate-500 hover:text-slate-200 disabled:opacity-40"
          title={t('Relire le mineur et les versions publiées', 'Read the miner and published versions again')}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> {t('Relire', 'Refresh')}
        </button>
      )}
    >
      <div className="grid gap-4">
        {loading && !plan ? (
          <p className="flex items-center gap-2 text-[13px] text-slate-400" role="status">
            <Loader2 className="w-4 h-4 animate-spin" /> {t('Lecture du mineur et des versions publiées…', 'Reading the miner and published versions…')}
          </p>
        ) : error ? (
          <p className="text-[13px] text-rose-300">{error}</p>
        ) : plan ? (
          <>
            {/* Version lue sur le mineur (rien pour ThorOS ni les ASIC : l'en-tete la donne). */}
            {plan.current && (
              <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[13px] max-w-md">
                <dt className="text-slate-500">{t('Installée', 'Installed')}</dt>
                <dd className="text-slate-200 min-w-0"><span className="font-mono break-all">{plan.current}</span>{plan.family ? <span className="text-slate-500"> · {plan.family}</span> : null}</dd>
                {plan.board && (
                  <>
                    <dt className="text-slate-500">{t('Carte', 'Board')}</dt>
                    <dd className="text-slate-300 break-words">{plan.board}</dd>
                  </>
                )}
                {plan.retiredBoard ? (
                  <>
                    <dt className="text-slate-500">{t('Dernière pour sa carte', 'Last for its board')}</dt>
                    <dd className="font-mono text-slate-200">{plan.retiredBoard.lastVersion}</dd>
                  </>
                ) : plan.target && (
                  <>
                    <dt className="text-slate-500">{t('Publiée', 'Published')}</dt>
                    <dd className="font-mono text-slate-200">
                      {plan.target}
                      {plan.notesUrl && (
                        <a href={plan.notesUrl} target="_blank" rel="noopener noreferrer" className="focus-ring ml-2 inline-flex items-center gap-1 font-sans text-[12px] text-sky-300 hover:text-sky-200">
                          {t('notes de version', 'release notes')} <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </dd>
                  </>
                )}
              </dl>
            )}

            {ota.active && job ? (
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-2 text-[13px] text-slate-200">
                  <Loader2 className="w-4 h-4 animate-spin text-btc-400" />
                  {t(`Mise à jour en cours : ${job.from} → ${job.to}`, `Update running: ${job.from} → ${job.to}`)}
                </span>
                <button type="button" onClick={onOpen} className="btn-secondary focus-ring">{t('Suivre', 'Follow')}</button>
              </div>
            ) : plan.fork && plan.ok ? (
              <div className="grid gap-3">
                <p className="flex items-start gap-2 text-[13px] text-amber-300 leading-relaxed">
                  <TriangleAlert className="w-4 h-4 mt-0.5 shrink-0" />
                  {t(
                    `Firmware dérivé (${plan.fork}) : aucune mise à jour n’est proposée. Le remplacer par ${plan.family} officiel reste possible, sur choix explicite.`,
                    `Derived firmware (${plan.fork}): no update is offered. Replacing it with the official ${plan.family} remains possible, by explicit choice.`,
                  )}
                </p>
                <div>
                  <button type="button" onClick={onOpen} disabled={Boolean(ota.busyElsewhere)} className="btn-secondary focus-ring !text-amber-300 disabled:opacity-50">
                    {t(`Installer ${plan.family} ${plan.target} officiel…`, `Install official ${plan.family} ${plan.target}…`)}
                  </button>
                </div>
              </div>
            ) : plan.ok ? (
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" onClick={onOpen} disabled={Boolean(ota.busyElsewhere)} className="btn-primary focus-ring disabled:opacity-50">
                  <ArrowUpCircle className="w-4 h-4" /> {t(`Mettre à jour vers ${plan.target}…`, `Update to ${plan.target}…`)}
                </button>
              </div>
            ) : plan.upToDate ? (
              <p className="flex items-center gap-2 text-[13px] text-emerald-300"><CheckCircle2 className="w-4 h-4" /> {say(plan.reason)}</p>
            ) : plan.retiredBoard ? (
              <RetiredBoardNote plan={plan} />
            ) : (
              <div className="grid gap-2">
                <div>
                  <button type="button" disabled className="btn-secondary opacity-50 cursor-not-allowed" aria-describedby={`firmware-reason-${minerId}`}>
                    <ArrowUpCircle className="w-4 h-4" /> {t('Mettre à jour', 'Update')}
                  </button>
                </div>
                <p id={`firmware-reason-${minerId}`} className="text-[13px] text-slate-400 leading-relaxed max-w-[68ch]">{say(plan.reason)}</p>
              </div>
            )}

            {ota.busyElsewhere && !ota.active && (
              <p className="text-[12.5px] text-slate-500">
                {t(`Une mise à jour tourne déjà sur ${ota.busyElsewhere.minerName} : une seule à la fois.`, `An update is already running on ${ota.busyElsewhere.minerName}: one at a time.`)}
              </p>
            )}
            {job && !ota.active && job.result && (
              <JobResult job={job} />
            )}
          </>
        ) : null}
      </div>
    </SettingSection>
  );
}

/** Carte qu'AxeOS ne reconnait plus (GT carte 800) : pourquoi rien n'est propose, et ou en lire plus. */
function RetiredBoardNote({ plan }: { plan: OtaPlan }) {
  const t = useT();
  const say = useSay();
  if (!plan.retiredBoard) return null;
  return (
    <div className="grid gap-2 rounded-lg border border-sky-400/20 bg-sky-400/[0.05] px-3 py-2.5 text-[13px] leading-relaxed text-slate-300 max-w-[68ch]">
      <p className="flex items-start gap-2">
        <Info className="w-4 h-4 mt-0.5 shrink-0 text-sky-300" />
        <span className="min-w-0">{say(plan.reason)}</span>
      </p>
      <a href={plan.retiredBoard.url} target="_blank" rel="noopener noreferrer" className="focus-ring ml-6 inline-flex w-fit items-center gap-1 text-[12.5px] text-sky-300 hover:text-sky-200">
        {t('L’explication des mainteneurs d’AxeOS', 'The AxeOS maintainers’ explanation')} <ExternalLink className="w-3.5 h-3.5" />
      </a>
    </div>
  );
}

function JobResult({ job }: { job: OtaJob }) {
  const say = useSay();
  const ok = job.step === 'done';
  return (
    <p
      role={ok ? 'status' : 'alert'}
      className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[13px] leading-relaxed ${
        ok ? 'border-emerald-400/25 bg-emerald-400/[0.06] text-emerald-200' : 'border-rose-400/25 bg-rose-400/[0.06] text-rose-200'
      }`}
    >
      {ok ? <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" /> : <TriangleAlert className="w-4 h-4 mt-0.5 shrink-0" />}
      <span className="min-w-0 break-words">{say(job.result)}</span>
    </p>
  );
}

/* ------------------------------------------------------------------ */
/*  Fenetre : confirmation, puis avancement                           */
/* ------------------------------------------------------------------ */

export function FirmwareUpdateDialog({ minerId, minerName, ota, onClose }: { minerId: string; minerName: string; ota: FirmwareJobState; onClose: () => void }) {
  const t = useT();
  const ref = useDialog<HTMLDivElement>(true);
  const [mode, setMode] = useState<'plan' | 'job'>(() => (ota.active ? 'job' : 'plan'));

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-3 sm:p-4" data-modal-overlay onClick={onClose}>
      <div className="absolute inset-0 bg-obsidian-950/70 backdrop-blur-sm" />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="firmware-dialog-title"
        tabIndex={-1}
        className="relative w-full max-w-lg max-h-[calc(100dvh-1.5rem)] overflow-y-auto nova-glass rounded-2xl p-5 sm:p-6 focus:outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start gap-2 mb-1">
          <HardDriveDownload className="w-5 h-5 mt-0.5 text-btc-500 shrink-0" />
          <div className="min-w-0">
            <h3 id="firmware-dialog-title" className="text-base font-semibold text-slate-100">
              {mode === 'job' ? t('Mise à jour du firmware', 'Firmware update') : t('Mettre à jour le firmware', 'Update the firmware')}
            </h3>
            <p className="text-[12.5px] text-slate-500 truncate">{minerName}</p>
          </div>
          <button type="button" onClick={onClose} className="focus-ring ml-auto p-1 text-slate-500 hover:text-slate-200" aria-label={t('Fermer', 'Close')}>
            <X className="w-4 h-4" />
          </button>
        </div>
        {mode === 'plan'
          ? <PlanView minerId={minerId} ota={ota} onClose={onClose} onStarted={() => { setMode('job'); ota.refresh(); }} />
          : <JobView ota={ota} onClose={onClose} onRetry={() => setMode('plan')} />}
      </div>
    </div>
  );
}

function PlanView({ minerId, ota, onClose, onStarted }: { minerId: string; ota: FirmwareJobState; onClose: () => void; onStarted: () => void }) {
  const t = useT();
  const say = useSay();
  const size = useSize();
  const { plan, error, loading } = useFirmwarePlan(minerId, 'dialog');
  const [forkAccepted, setForkAccepted] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<Msg | null>(null);

  const start = async () => {
    if (!plan?.current || !plan.target || starting) return;
    setStarting(true);
    setStartError(null);
    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minerId, current: plan.current, target: plan.target, allowFork: Boolean(plan.fork) && forkAccepted }),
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

  if (loading) {
    return (
      <p className="flex items-center gap-2 py-6 text-[13px] text-slate-400" role="status">
        <Loader2 className="w-4 h-4 animate-spin" /> {t('Lecture de la carte du mineur et des versions publiées…', 'Reading the miner’s board and the published versions…')}
      </p>
    );
  }
  if (error || !plan) {
    return (
      <div className="pt-3 grid gap-4">
        <p className="text-[13px] text-rose-300">{error || t('Réponse vide.', 'Empty answer.')}</p>
        <div className="flex justify-end"><button type="button" onClick={onClose} className="btn-secondary focus-ring">{t('Fermer', 'Close')}</button></div>
      </div>
    );
  }

  const blocked = !plan.ok;
  const needsFork = Boolean(plan.fork) && !forkAccepted;
  const busy = ota.busyElsewhere;
  const canStart = !blocked && !needsFork && !busy && !starting;

  return (
    <div className="pt-3 grid gap-4">
      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3 text-[13px]">
        <dt className="text-slate-500">{t('Modèle', 'Model')}</dt>
        <dd className="text-slate-200 break-words">{plan.board || plan.family || '—'}</dd>
        <dt className="text-slate-500">{t('Version actuelle', 'Current version')}</dt>
        <dd className="font-mono text-slate-200 break-all">{plan.current ?? '—'}</dd>
        {plan.retiredBoard ? (
          <>
            <dt className="text-slate-500">{t('Dernière pour sa carte', 'Last for its board')}</dt>
            <dd className="font-mono text-slate-200">{plan.retiredBoard.lastVersion}</dd>
          </>
        ) : (
          <>
            <dt className="text-slate-500">{t('Version cible', 'Target version')}</dt>
            <dd className="min-w-0 text-slate-100">
              {plan.target ? (
                <>
                  <span className="font-mono font-semibold text-btc-300 break-all">{plan.target}</span>
                  <span className="text-[12px] text-slate-500"> · {plan.family} · {plan.kind === 'test' ? t('version de test', 'test build') : t('version finale', 'final release')}</span>
                </>
              ) : '—'}
            </dd>
          </>
        )}
      </dl>

      {plan.retiredBoard ? (
        <RetiredBoardNote plan={plan} />
      ) : blocked ? (
        <p className={`text-[13px] leading-relaxed ${plan.upToDate ? 'text-emerald-300' : 'text-slate-300'}`}>{say(plan.reason)}</p>
      ) : (
        <>
          {plan.files && plan.files.length > 0 && (
            <div className="text-[13px]">
              <div className="text-slate-400 mb-1.5">{t('Fichiers envoyés, dans cet ordre :', 'Files sent, in this order:')}</div>
              <ol className="grid gap-1">
                {plan.files.map((file, index) => (
                  <li key={file.name} className="flex flex-wrap items-baseline gap-x-2 text-slate-300">
                    <span className="text-slate-500">{index + 1}.</span>
                    <span className="font-mono break-all">{file.name}</span>
                    <span className="text-[12px] text-slate-500">
                      {file.kind === 'www' ? t('interface web', 'web interface') : t('firmware', 'firmware')} · {size(file.size)}
                      {file.sha256 ? ` · ${t('SHA-256 vérifié', 'SHA-256 checked')}` : ''}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {(plan.notes ?? []).map((note, index) => (
            <p
              key={index}
              className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[12.5px] leading-relaxed ${
                index === 0 && plan.fork ? 'border-amber-400/30 bg-amber-400/[0.07] text-amber-200' : 'border-white/10 bg-white/[0.02] text-slate-400'
              }`}
            >
              {index === 0 && plan.fork && <TriangleAlert className="w-4 h-4 mt-0.5 shrink-0" />}
              <span>{say(note)}</span>
            </p>
          ))}
          <p className="text-[12.5px] text-slate-400 leading-relaxed">
            {t(
              'Le mineur arrête de miner 1 à 3 minutes : envoi, redémarrage, puis vérification de la nouvelle version. Ne le débranche pas pendant ce temps.',
              'The miner stops mining for 1 to 3 minutes: upload, reboot, then the new version is checked. Do not unplug it meanwhile.',
            )}
          </p>
          {plan.fork && (
            <label className="flex items-start gap-2.5 text-[13px] text-slate-200 cursor-pointer">
              <input type="checkbox" checked={forkAccepted} onChange={(event) => setForkAccepted(event.target.checked)} className="mt-0.5 w-4 h-4 accent-btc-500 shrink-0" />
              <span>{t(`Je remplace ${plan.fork} par ${plan.family} ${plan.target} officiel.`, `I replace ${plan.fork} with the official ${plan.family} ${plan.target}.`)}</span>
            </label>
          )}
          {busy && (
            <p className="text-[12.5px] text-amber-300">
              {t(`Une mise à jour tourne déjà sur ${busy.minerName} : une seule à la fois.`, `An update is already running on ${busy.minerName}: one at a time.`)}
            </p>
          )}
        </>
      )}

      {startError && <p role="alert" className="text-[13px] text-rose-300 leading-relaxed">{say(startError)}</p>}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {plan.notesUrl && !plan.retiredBoard && (
          <a href={plan.notesUrl} target="_blank" rel="noopener noreferrer" className="focus-ring mr-auto inline-flex items-center gap-1 text-[12.5px] text-sky-300 hover:text-sky-200">
            {t('Notes de version', 'Release notes')} <ExternalLink className="w-3.5 h-3.5" />
          </a>
        )}
        <button type="button" onClick={onClose} className="btn-secondary focus-ring">{blocked ? t('Fermer', 'Close') : t('Annuler', 'Cancel')}</button>
        {!blocked && (
          <button type="button" onClick={() => void start()} disabled={!canStart} className="btn-primary focus-ring disabled:opacity-50">
            {starting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowUpCircle className="w-4 h-4" />}
            {t(`Mettre à jour vers ${plan.target}`, `Update to ${plan.target}`)}
          </button>
        )}
      </div>
    </div>
  );
}

const STEP_ORDER: OtaStep[] = ['download', 'verify', 'upload-www', 'upload-firmware', 'reboot', 'done'];

export function stepLabel(step: OtaStep, files: OtaFileView[], t: (fr: string, en: string) => string): string {
  const firmware = files.find((file) => file.kind === 'firmware')?.name ?? 'esp-miner.bin';
  switch (step) {
    case 'download': return t('Téléchargement depuis GitHub', 'Download from GitHub');
    case 'verify': return t('Vérification : taille, SHA-256, carte', 'Checks: size, SHA-256, board');
    case 'upload-www': return t('Envoi de l’interface (www.bin)', 'Sending the web interface (www.bin)');
    case 'upload-firmware': return t(`Envoi du firmware (${firmware})`, `Sending the firmware (${firmware})`);
    default: return t('Redémarrage, puis lecture de la nouvelle version', 'Reboot, then reading the new version');
  }
}

function JobView({ ota, onClose, onRetry }: { ota: FirmwareJobState; onClose: () => void; onRetry: () => void }) {
  const t = useT();
  const job = ota.job;
  if (!job) {
    return (
      <p className="flex items-center gap-2 py-6 text-[13px] text-slate-400" role="status">
        <Loader2 className="w-4 h-4 animate-spin" /> {t('Lancement…', 'Starting…')}
      </p>
    );
  }
  const steps = STEP_ORDER.filter((step) => step !== 'done' && (step !== 'upload-www' || job.files.some((file) => file.kind === 'www')));
  const at = job.step === 'done' ? STEP_ORDER.length : STEP_ORDER.indexOf(job.step);
  const finished = !isActive(job);

  return (
    <div className="pt-3 grid gap-4">
      <p className="font-mono text-[13px] text-slate-200">{job.from} → <span className="text-btc-300 font-semibold">{job.to}</span></p>
      {job.step !== 'error' && (
        <ol className="grid gap-2" aria-live="polite">
          {steps.map((step) => {
            const index = STEP_ORDER.indexOf(step);
            const state = index < at ? 'done' : index === at ? 'active' : 'todo';
            return (
              <li key={step} className="grid gap-1">
                <div className={`flex items-center gap-2 text-[13px] ${state === 'todo' ? 'text-slate-500' : 'text-slate-200'}`}>
                  {state === 'done'
                    ? <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    : state === 'active'
                      ? <Loader2 className="w-4 h-4 animate-spin text-btc-400 shrink-0" />
                      : <span className="w-4 h-4 shrink-0 rounded-full border border-white/15" />}
                  <span className="min-w-0 break-words">{stepLabel(step, job.files, t)}</span>
                  {state === 'active' && job.progress !== undefined && <span className="ml-auto font-mono text-[12px] text-slate-400">{Math.round(job.progress * 100)} %</span>}
                </div>
                {state === 'active' && job.progress !== undefined && (
                  <div className="ml-6 h-1.5 rounded-full bg-white/[0.06] overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(job.progress * 100)}>
                    <div className="h-full bg-btc-500 transition-[width] duration-500" style={{ width: `${Math.round(job.progress * 100)}%` }} />
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {finished ? (
        <JobResult job={job} />
      ) : (
        <p className="text-[12.5px] text-slate-500 leading-relaxed">
          {t(
            'Tu peux fermer cette fenêtre : la mise à jour continue sur le serveur. Ne débranche pas le mineur.',
            'You can close this window: the update keeps running on the server. Do not unplug the miner.',
          )}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {job.step === 'error' && <button type="button" onClick={onRetry} className="btn-secondary focus-ring">{t('Revoir', 'Review')}</button>}
        <button type="button" onClick={onClose} className={finished ? 'btn-primary focus-ring' : 'btn-secondary focus-ring'}>{t('Fermer', 'Close')}</button>
      </div>
    </div>
  );
}
