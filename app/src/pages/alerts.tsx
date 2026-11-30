import { useState, useEffect, useMemo } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { Bell, Search, ChevronLeft, ChevronRight, Download, Trash2 } from 'lucide-react';
import { formatTime } from '@/lib/format';
import { exportCsv } from '@/lib/export-csv';
import { getPollCache, setPollCache, useSmartPolling } from '@/lib/use-smart-polling';
import { useT, useLang } from '@/lib/i18n';
import { InsightsTabs } from '@/components/PageTabs';
import { useToast } from '@/components/ToastProvider';
import { alertRefKey, feedItems, feedText, isStale, PROBLEM_TYPES, type AlertEvent, type AlertRef } from '@/lib/alert-feed';
import { clockLabel, distinctNames } from '@/lib/use-fleet-history';

const TYPE_META: Record<string, { label: string; labelEn: string; chip: string; dot: string }> = {
  offline: { label: 'HORS LIGNE', labelEn: 'OFFLINE', chip: 'bg-rose-500/10 text-rose-400 border-rose-500/20', dot: 'bg-rose-500 dot-glow-rose' },
  thermal: { label: 'THERMIQUE', labelEn: 'THERMAL', chip: 'bg-rose-500/10 text-rose-400 border-rose-500/20', dot: 'bg-rose-500 dot-glow-rose' },
  'pool-down': { label: 'POOL HS', labelEn: 'POOL DOWN', chip: 'bg-rose-500/10 text-rose-400 border-rose-500/20', dot: 'bg-rose-500 dot-glow-rose' },
  'hashrate-drop': { label: 'HASHRATE', labelEn: 'HASHRATE', chip: 'bg-amber-500/10 text-amber-500 border-amber-500/20', dot: 'bg-amber-500 dot-glow-amber' },
  anomaly: { label: 'ANOMALIE', labelEn: 'ANOMALY', chip: 'bg-btc-500/10 text-btc-500 border-btc-500/20', dot: 'bg-btc-500 dot-glow-btc' },
  'chip-errors': { label: 'ERREURS PUCE', labelEn: 'CHIP ERRORS', chip: 'bg-amber-500/10 text-amber-500 border-amber-500/20', dot: 'bg-amber-500 dot-glow-amber' },
  'chip-weak': { label: 'PUCE FAIBLE', labelEn: 'WEAK CHIP', chip: 'bg-amber-500/10 text-amber-500 border-amber-500/20', dot: 'bg-amber-500 dot-glow-amber' },
  'chip-hot': { label: 'PUCE CHAUDE', labelEn: 'HOT CHIP', chip: 'bg-rose-500/10 text-rose-400 border-rose-500/20', dot: 'bg-rose-500 dot-glow-rose' },
  'daily-report': { label: 'RAPPORT', labelEn: 'REPORT', chip: 'bg-blue-500/10 text-blue-400 border-blue-500/20', dot: 'bg-blue-500' },
  'weekly-report': { label: 'BILAN DE LA SEMAINE', labelEn: 'WEEKLY REPORT', chip: 'bg-blue-500/10 text-blue-400 border-blue-500/20', dot: 'bg-blue-500' },
  'monthly-report': { label: 'BILAN DU MOIS', labelEn: 'MONTHLY REPORT', chip: 'bg-blue-500/10 text-blue-400 border-blue-500/20', dot: 'bg-blue-500' },
  maintenance: { label: 'MAINTENANCE', labelEn: 'MAINTENANCE', chip: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20', dot: 'bg-emerald-500 dot-glow-emerald' },
};

const ALL_TYPES = Object.keys(TYPE_META);
const CRITICAL_TYPES = new Set(['thermal', 'pool-down', 'offline', 'chip-hot']);
const ROWS_PER_PAGE = 25;
/** Un effacement se confirme d'un second clic dans ce delai. */
const CONFIRM_MS = 4000;

type FleetNames = { fleet: Array<{ id: string; name: string; ip?: string }> };

export default function AlertsPage() {
  const t = useT();
  const { lang } = useLang();
  const [events, setEvents] = useState<AlertEvent[]>(() => getPollCache<AlertEvent[]>('alerts-history') ?? []);
  const [loading, setLoading] = useState(() => getPollCache('alerts-history') === null);
  // Heure de la lecture : une alerte sans rappel depuis trop longtemps n'est plus en cours.
  const [loadedAt, setLoadedAt] = useState(0);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const { toast } = useToast();
  const [deleting, setDeleting] = useState(false);
  const [clearConfirm, setClearConfirm] = useState(false);

  // Les noms de la flotte departagent les homonymes (« Bitaxe .43 »).
  const { data: fleetData } = useSmartPolling<FleetNames>(
    async () => {
      const res = await fetch('/api/miner/fleet');
      if (!res.ok) throw new Error('Flotte indisponible');
      return res.json();
    },
    { intervalMs: 60_000, cacheKey: 'fleet' },
  );

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/alerts/history?limit=1000');
        if (!res.ok) return;
        const data = await res.json();
        setPollCache('alerts-history', data.events || []);
        setEvents(data.events || []);
        setLoadedAt(Date.now());
      } catch { /* ignore */ }
      setLoading(false);
    })();
  }, []);

  /**
   * Un incident par ligne : les mineurs tombes ensemble et les rappels d'une
   * meme panne ne s'empilent plus, et les pannes se lisent dans la langue de
   * l'interface, quelle que soit celle des messages envoyes.
   */
  const incidents = useMemo(() => {
    const names = distinctNames(fleetData?.fleet ?? []);
    return feedItems(events).map((item) => {
      const minerNames = item.miners.map((miner) => names.get(miner.id) ?? miner.name);
      const resolved = PROBLEM_TYPES.has(item.type) && item.resolved;
      const past = resolved || isStale(item, loadedAt);
      return { item, minerNames, resolved, past, text: feedText(item, minerNames, { resolved, past }, t) };
    });
  }, [events, fleetData, loadedAt, t]);

  const filtered = useMemo(() => {
    let list = incidents;
    if (typeFilter) list = list.filter((row) => row.item.type === typeFilter);
    if (search) {
      const query = search.toLowerCase();
      list = list.filter((row) => row.minerNames.some((name) => name.toLowerCase().includes(query))
        || row.text.toLowerCase().includes(query)
        || row.item.message.toLowerCase().includes(query));
    }
    return list;
  }, [incidents, typeFilter, search]);

  // L'export garde chaque envoi : c'est la matiere brute.
  const exportedEvents = useMemo(() => {
    const query = search.toLowerCase();
    return events.filter((event) => (!typeFilter || event.type === typeFilter)
      && (!query || event.minerName.toLowerCase().includes(query) || event.message.toLowerCase().includes(query)));
  }, [events, typeFilter, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / ROWS_PER_PAGE));
  const currentPage = Math.min(page, totalPages);
  const paginated = filtered.slice((currentPage - 1) * ROWS_PER_PAGE, currentPage * ROWS_PER_PAGE);

  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const row of incidents) counts[row.item.type] = (counts[row.item.type] || 0) + 1;
    return counts;
  }, [incidents]);

  const criticalCount = incidents.filter((row) => CRITICAL_TYPES.has(row.item.type)).length;
  const ongoingCount = incidents.filter((row) => PROBLEM_TYPES.has(row.item.type) && !row.past).length;
  const filtering = Boolean(typeFilter || search);

  /**
   * Efface du journal une ligne (tous ses envois), ce que montrent le filtre et
   * la recherche, ou tout. Les alertes continuent ; un rapport efface ne
   * repart pas (voir server/alert-history).
   */
  const removeEvents = async (target: 'all' | AlertRef[], done: string) => {
    setDeleting(true);
    try {
      const res = await fetch('/api/alerts/history', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(target === 'all' ? { all: true } : { events: target }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || `HTTP ${res.status}`);
      const gone = target === 'all' ? null : new Set(target.map(alertRefKey));
      const next = gone ? events.filter((event) => !gone.has(alertRefKey(event))) : [];
      setEvents(next);
      setPollCache('alerts-history', next);
      toast('success', done);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      toast('error', t(`Effacement impossible : ${reason}`, `Could not delete: ${reason}`));
    }
    setDeleting(false);
  };

  return (
    <>
      <Head><title>{`${t('Alertes', 'Alerts')} · FindMyMiners`}</title></Head>

      <InsightsTabs active="alerts" />

      <p className="page-intro">
        {t(
          'Tout ce qui est arrivé à ta flotte, un incident par ligne : une panne de plusieurs mineurs et ses rappels tiennent ensemble. Clique sur un type pour filtrer.',
          'Everything that happened to your fleet, one incident per line: an outage of several miners and its reminders stay together. Click a type to filter.',
        )}
      </p>

      {/* Dense KPI Row */}
      <section className="grid grid-cols-3 gap-4 stagger">
        <div className="nova-glass p-4 flex flex-col justify-between transition-transform hover:-translate-y-[1px]">
          <div className="kicker mb-3">{t('Incidents critiques', 'Critical incidents')}</div>
          <div className={`font-mono text-3xl font-bold tracking-tight ${criticalCount > 0 ? 'text-rose-500 glow-rose' : 'text-slate-100'}`}>{criticalCount}</div>
          <div className="text-[11px] font-mono text-slate-500 mt-2">{t('Pannes, surchauffes et pool', 'Outages, overheating and pool')}</div>
        </div>
        <div className="nova-glass p-4 flex flex-col justify-between transition-transform hover:-translate-y-[1px]">
          <div className="kicker mb-3">{t('En cours', 'Ongoing')}</div>
          <div className={`font-mono text-3xl font-bold tracking-tight ${ongoingCount > 0 ? 'text-amber-400' : 'text-slate-100'}`}>{ongoingCount}</div>
          <div className="text-[11px] font-mono text-slate-500 mt-2">{t('Pas encore revenus à la normale', 'Not back to normal yet')}</div>
        </div>
        <div className="nova-glass p-4 flex flex-col justify-between transition-transform hover:-translate-y-[1px]">
          <div className="kicker mb-3">{t('Incidents', 'Incidents')}</div>
          <div className="font-mono text-3xl text-slate-100 font-bold tracking-tight">{incidents.length}</div>
          <div className="text-[11px] font-mono text-slate-500 mt-2">{t(`Regroupent ${events.length} envois`, `Grouping ${events.length} sends`)}</div>
        </div>
      </section>

      {/* Incident Stream */}
      <div className="nova-glass flex flex-col overflow-hidden relative min-h-[420px]">

        {/* Toolbar: filters + search + export */}
        <div className="flex items-center justify-between gap-3 px-5 py-3 border-b border-white/5 bg-white/[0.01] flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => { setTypeFilter(null); setPage(1); }}
              aria-pressed={!typeFilter}
              className={`focus-ring text-[11px] font-mono font-semibold px-2 py-1 rounded border transition-colors ${
                !typeFilter
                  ? 'bg-white/10 text-slate-100 border-white/20'
                  : 'bg-white/[0.02] text-slate-500 border-white/5 hover:text-slate-300'
              }`}
            >
              {t('TOUS', 'ALL')} ({incidents.length})
            </button>
            {/* Seuls les types présents (et le filtre choisi) : onze puces dont
                sept à zéro occupaient six lignes sur téléphone. */}
            {ALL_TYPES.filter((type) => (typeCounts[type] || 0) > 0 || typeFilter === type).map((type) => {
              const meta = TYPE_META[type];
              const active = typeFilter === type;
              const count = typeCounts[type] || 0;
              return (
                <button
                  key={type}
                  type="button"
                  onClick={() => { setTypeFilter(active ? null : type); setPage(1); }}
                  aria-pressed={active}
                  className={`focus-ring text-[11px] font-mono font-semibold px-2 py-1 rounded border transition-colors ${
                    active ? meta.chip : 'bg-white/[0.02] text-slate-500 border-white/5 hover:text-slate-300'
                  }`}
                >
                  {t(meta.label, meta.labelEn)} ({count})
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={search}
                onChange={(event) => { setSearch(event.target.value); setPage(1); }}
                placeholder={t('Rechercher mineur ou message...', 'Search miner or message...')}
                className="focus-ring bg-obsidian-950 border border-white/10 rounded-md py-1 pl-8 pr-3 text-xs text-slate-200 w-48 md:w-64 placeholder:text-slate-600"
              />
            </div>
            <button
              type="button"
              onClick={() => exportCsv(
                // Heure locale et libellés de la page : le fichier se lit tel
                // quel dans Excel (point-virgule en français, voir exportCsv).
                exportedEvents.map((e) => ({
                  time: new Date(e.ts).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-GB'),
                  type: TYPE_META[e.type] ? t(TYPE_META[e.type].label, TYPE_META[e.type].labelEn) : e.type,
                  miner: e.minerName,
                  message: e.message,
                })),
                `${t('alertes', 'alerts')}-${new Date().toISOString().slice(0, 10)}.csv`,
                [
                  { key: 'time', label: t('Date', 'Time') },
                  { key: 'type', label: t('Type', 'Type') },
                  { key: 'miner', label: t('Mineur', 'Miner') },
                  { key: 'message', label: t('Message', 'Message') },
                ],
                lang === 'fr' ? ';' : ',',
              )}
              disabled={exportedEvents.length === 0}
              className="focus-ring text-xs font-semibold px-3 py-1.5 rounded bg-white/5 border border-white/10 text-slate-300 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-50 flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> {t('Exporter CSV', 'Export CSV')}
            </button>
            {/* Ce que montrent le filtre et la recherche, ou tout le journal ;
                second clic pour confirmer, comme la suppression d'un mineur. */}
            <button
              type="button"
              onClick={() => {
                if (!clearConfirm) {
                  setClearConfirm(true);
                  setTimeout(() => setClearConfirm(false), CONFIRM_MS);
                  return;
                }
                setClearConfirm(false);
                const count = filtered.length;
                void removeEvents(
                  filtering ? filtered.flatMap((row) => row.item.refs) : 'all',
                  filtering
                    ? t(`${count} incident${count > 1 ? 's' : ''} effacé${count > 1 ? 's' : ''} du journal.`, `${count} incident${count > 1 ? 's' : ''} removed from the log.`)
                    : t('Journal d’alertes vidé.', 'Alert log cleared.'),
                );
              }}
              disabled={deleting || filtered.length === 0}
              title={filtering
                ? t('Efface du journal les incidents que montrent le filtre et la recherche', 'Removes the incidents shown by the filter and search from the log')
                : t('Efface tout le journal d’alertes', 'Clears the whole alert log')}
              className={`focus-ring text-xs font-semibold px-3 py-1.5 rounded border transition-colors disabled:opacity-50 flex items-center gap-1.5 ${
                clearConfirm ? 'bg-rose-500/10 border-rose-500/30 text-rose-400' : 'bg-white/5 border-white/10 text-slate-300 hover:text-rose-300 hover:bg-white/10'
              }`}
            >
              <Trash2 className="w-3.5 h-3.5" />
              {clearConfirm
                ? t('Clique pour confirmer', 'Click to confirm')
                : filtering ? t(`Effacer ces ${filtered.length}`, `Delete these ${filtered.length}`) : t('Tout effacer', 'Clear all')}
            </button>
          </div>
        </div>

        {/* Event list */}
        <div className="flex-1 overflow-auto px-5">
          {loading ? (
            <div className="py-4 space-y-3">
              {[0, 1, 2, 3, 4].map((index) => (
                <div key={index} className="nova-shimmer h-12 rounded" />
              ))}
            </div>
          ) : paginated.length === 0 ? (
            <div className="py-24 text-center">
              <div className="inline-flex items-center justify-center w-12 h-12 rounded-full border border-dashed border-slate-600 mb-4 bg-obsidian-950">
                <Bell className="w-5 h-5 text-slate-500" />
              </div>
              <h3 className="text-slate-300 font-sans font-semibold mb-1 text-sm">
                {search || typeFilter ? t('Aucune alerte correspondante', 'No matching alert') : t('Tout va bien', 'All good')}
              </h3>
              <p className="text-slate-500 font-sans text-xs mb-4 max-w-sm mx-auto">
                {search || typeFilter
                  ? t('Essaie un autre filtre ou une autre recherche.', 'Try another filter or search.')
                  : t('Ta flotte fonctionne normalement. Les alertes apparaîtront ici en cas d’anomalie de température, de hashrate ou de connectivité.', 'Your fleet is running normally. Alerts will appear here on temperature, hashrate or connectivity anomalies.')}
              </p>
              {!search && !typeFilter && (
                <Link
                  href="/settings?tab=general"
                  className="focus-ring inline-block bg-white text-obsidian-950 font-sans font-semibold text-xs px-4 py-2 rounded shadow hover:bg-slate-200 transition-colors"
                >
                  {t('Configurer les seuils d’alerte', 'Configure alert thresholds')}
                </Link>
              )}
            </div>
          ) : (
            <div className="divide-y divide-white/[0.03]">
              {paginated.map(({ item, minerNames, resolved, past, text }) => {
                const meta = TYPE_META[item.type] || TYPE_META.anomaly;
                const sinceDay = new Date(item.since).toDateString() !== new Date(item.ts).toDateString();
                return (
                  <div key={item.key} className="flex gap-3 py-3">
                    <div className="mt-1.5"><div className={`w-1.5 h-1.5 rounded-full ${past ? 'bg-slate-600' : meta.dot}`} /></div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 mb-1 flex-wrap">
                        <span className="text-sm font-sans font-semibold text-slate-200">
                          {minerNames.length > 1 ? t(`${minerNames.length} mineurs`, `${minerNames.length} miners`) : minerNames[0]}
                        </span>
                        <span className={`text-[11px] font-mono font-semibold border px-1 py-0.5 rounded ${past ? 'bg-white/[0.03] text-slate-400 border-white/10' : meta.chip}`}>{t(meta.label, meta.labelEn)}</span>
                        {resolved && (
                          <span className="text-[11px] font-mono font-semibold border px-1 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border-emerald-500/20">{t('RÉSOLU', 'RESOLVED')}</span>
                        )}
                        <span className="text-[11px] text-slate-500 font-mono ml-auto shrink-0">{formatTime(item.ts, lang)}</span>
                      </div>
                      <p className={`text-xs font-sans m-0 ${past ? 'text-slate-500' : 'text-slate-400'}`}>{text}</p>
                      {item.sends > 1 && (
                        <p className="mt-0.5 text-[11px] text-slate-500 m-0">
                          {t(`Signalé ${sinceDay ? 'le' : 'à'} ${clockLabel(item.since, lang, sinceDay)}, puis rappelé ${item.sends - 1} fois`, `Reported ${sinceDay ? 'on' : 'at'} ${clockLabel(item.since, lang, sinceDay)}, then reminded ${item.sends - 1} time${item.sends > 2 ? 's' : ''}`)}
                        </p>
                      )}
                    </div>
                    <DeleteIncidentButton
                      label={minerNames.length > 1 ? t(`${minerNames.length} mineurs`, `${minerNames.length} miners`) : minerNames[0] || t(meta.label, meta.labelEn)}
                      disabled={deleting}
                      onDelete={() => void removeEvents(item.refs, t('Incident effacé du journal.', 'Incident removed from the log.'))}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-white/5 bg-white/[0.01] font-mono text-[11px] text-slate-500">
            <span>
              {(currentPage - 1) * ROWS_PER_PAGE + 1}–{(currentPage - 1) * ROWS_PER_PAGE + paginated.length} {t('sur', 'of')} {filtered.length}
            </span>
            <div className="flex items-center gap-3">
              <span>{t('Page', 'Page')} {currentPage} / {totalPages}</span>
              <div className="inline-flex gap-1">
                <button
                  type="button"
                  disabled={currentPage <= 1}
                  onClick={() => setPage(currentPage - 1)}
                  className="focus-ring w-7 h-7 rounded border border-white/10 bg-white/5 grid place-items-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={currentPage >= totalPages}
                  onClick={() => setPage(currentPage + 1)}
                  className="focus-ring w-7 h-7 rounded border border-white/10 bg-white/5 grid place-items-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

/** Efface une ligne du journal au second clic, comme la suppression d'un mineur. */
function DeleteIncidentButton({ label, disabled, onDelete }: { label: string; disabled: boolean; onDelete: () => void }) {
  const t = useT();
  const [confirm, setConfirm] = useState(false);
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => {
        if (!confirm) {
          setConfirm(true);
          setTimeout(() => setConfirm(false), CONFIRM_MS);
          return;
        }
        setConfirm(false);
        onDelete();
      }}
      title={confirm ? t('Clique encore pour effacer', 'Click again to delete') : t('Effacer du journal', 'Remove from the log')}
      aria-label={confirm ? t(`Confirmer l’effacement : ${label}`, `Confirm removal: ${label}`) : t(`Effacer du journal : ${label}`, `Remove from the log: ${label}`)}
      className={`focus-ring shrink-0 self-start w-7 h-7 rounded border grid place-items-center transition-colors disabled:opacity-40 ${
        confirm ? 'text-rose-400 bg-rose-500/10 border-rose-500/30' : 'text-slate-500 border-transparent hover:text-rose-300 hover:bg-white/5'
      }`}
    >
      <Trash2 className="w-3.5 h-3.5" />
    </button>
  );
}
