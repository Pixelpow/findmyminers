import { useCallback, useMemo, useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { OctagonAlert, TriangleAlert } from 'lucide-react';
import { useSmartPolling } from '@/lib/use-smart-polling';
import { useLang } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';
import { TempValue, useTouchTips } from '@/components/charts';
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
import {
  DEVIATION_SPAN_C,
  HEAT_MAX_C,
  HEAT_MIN_C,
  TEMP_CRIT_C,
  TEMP_WARN_C,
  deviationColor,
  deviationGradient,
  heatColor,
  heatGradient,
} from '@/lib/temperature';

type FleetMiner = {
  id: string;
  name: string;
  ip?: string;
  model?: string;
  online: boolean;
  latest?: { tempAvg?: number } | null;
};

type FleetData = { fleet: FleetMiner[] };

/** 48 colonnes : un quart d'heure sur 12 h, une demi-heure sur 24 h. */
const MATRIX_POINTS = 48;
const RANGES: HistoryRange[] = ['6h', '12h', '24h', '7d', '30d', 'all'];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type Row = {
  id: string;
  name: string;
  temps: (number | null)[];
  mean: number;
  low: number;
  peak: number;
  peakIndex: number;
  now: number;
  deviationNow: number;
};

/** Colonnes qui portent une heure ronde, assez espacees pour se lire. */
function axisLabels(history: FleetHistory, lang: 'fr' | 'en'): string[] {
  const span = history.to - history.from;
  // 30 jours et « Tout » : une marque par semaine, puis par mois environ.
  const step = span > 200 * DAY ? 91 * DAY
    : span > 45 * DAY ? 30 * DAY
      : span > 8 * DAY ? 7 * DAY
        : history.range === '7d' ? DAY : history.range === '24h' ? 4 * HOUR : history.range === '12h' ? 2 * HOUR : HOUR;
  const offset = -new Date(history.from).getTimezoneOffset() * 60_000;
  const locale = lang === 'fr' ? 'fr-FR' : 'en-GB';
  return history.buckets.map((start) => {
    const end = start + history.bucketMs;
    // Le premier multiple de `step` (heure locale) qui tombe dans la colonne.
    const mark = Math.ceil((start + offset) / step) * step - offset;
    if (mark >= end) return '';
    if (step > DAY) return new Date(mark).toLocaleDateString(locale, { day: 'numeric', month: 'short' });
    return step === DAY
      ? new Date(mark).toLocaleDateString(locale, { weekday: 'short', day: 'numeric' })
      : clockLabel(mark, lang);
  });
}

/**
 * Matrice mineurs × tranches de temps : une case par tranche, sa couleur dit
 * la valeur, son infobulle (survol, ou toucher) la donne exactement. Les trous
 * de mesure restent des cases vides, et les reglages sont reportes en traits
 * verticaux.
 */
function HeatMatrix({
  history,
  rows,
  color,
  cellTitle,
  summaryHeader,
  summary,
  gapLabel,
  markers,
  lang,
}: {
  history: FleetHistory;
  rows: Row[];
  color: (row: Row, value: number) => string;
  cellTitle: (row: Row, index: number) => string;
  summaryHeader: React.ReactNode;
  summary: (row: Row) => React.ReactNode;
  gapLabel: string;
  markers: Array<{ ts: number; label: string; title: string }>;
  lang: 'fr' | 'en';
}) {
  const [tipHandlers, tipBubble] = useTouchTips();
  const columns = history.buckets.length;
  const labels = axisLabels(history, lang);
  const span = history.to - history.from;

  const gaps: Array<[number, number]> = [];
  let open = -1;
  history.buckets.forEach((_, i) => {
    const empty = rows.every((row) => row.temps[i] == null);
    if (empty && open < 0) open = i;
    if (!empty && open >= 0) { gaps.push([open, i]); open = -1; }
  });
  if (open >= 0) gaps.push([open, columns]);

  const visibleMarkers = markers.filter((m) => m.ts >= history.from && m.ts <= history.to);
  const latest = visibleMarkers[visibleMarkers.length - 1];
  const at = (ts: number) => ((ts - history.from) / span) * 100;

  return (
    <div className="overflow-x-auto" {...tipHandlers}>
      {tipBubble}
      {/* Sous 640 px, noms plus étroits (le nom entier reste au toucher) :
          les cases passent d'environ 3 à 7 px de large. */}
      <div className="flex gap-3 min-w-[760px] pb-1">
        <div className="w-[96px] sm:w-[150px] shrink-0">
          <div className="h-[22px]" />
          <div className="flex flex-col gap-[2px]">
            {rows.map((row) => (
              <div key={row.id} className="h-[26px] flex items-center text-[13px] font-medium text-slate-200 truncate" title={row.name}>{row.name}</div>
            ))}
          </div>
        </div>

        <div className="flex-1 min-w-0 pb-6">
          <div className="relative h-[22px] grid gap-[2px] text-[11px] text-slate-500 tabular-nums" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {labels.map((label, i) => (
              <span key={history.buckets[i]} className="whitespace-nowrap overflow-visible">{label}</span>
            ))}
          </div>
          <div className="relative">
            <div className="grid gap-[2px]" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
              {rows.flatMap((row) => row.temps.map((value, i) => (
                <span
                  key={`${row.id}-${history.buckets[i]}`}
                  title={cellTitle(row, i)}
                  className={`block h-[26px] rounded-[3px] hover:outline hover:outline-2 hover:outline-slate-100 hover:relative hover:z-10 data-tip:outline data-tip:outline-2 data-tip:outline-slate-100 data-tip:relative data-tip:z-10 ${value == null ? 'border border-white/10' : ''}`}
                  style={value == null ? undefined : { background: color(row, value) }}
                />
              )))}
            </div>
            {gaps.filter(([a, b]) => b - a >= 4).map(([a, b]) => (
              <span
                key={a}
                className="absolute top-1/2 -translate-y-1/2 flex justify-center pointer-events-none"
                style={{ left: `${(a / columns) * 100}%`, width: `${((b - a) / columns) * 100}%` }}
              >
                <span className="px-2 py-0.5 rounded bg-obsidian-950/90 text-[12px] text-slate-400 text-center">{gapLabel}</span>
              </span>
            ))}
            {visibleMarkers.map((marker) => (
              <span
                key={marker.ts}
                title={marker.title}
                className="absolute -top-1 -bottom-1 w-[2px] -translate-x-1/2 bg-slate-100/80"
                style={{ left: `${at(marker.ts)}%` }}
              />
            ))}
            {latest && (
              <span
                className={`absolute top-[calc(100%+6px)] whitespace-nowrap text-[12px] text-slate-300 ${at(latest.ts) > 60 ? '-translate-x-full' : ''}`}
                style={{ left: `${at(latest.ts)}%` }}
              >
                {at(latest.ts) > 60 ? `${latest.label} ▲` : `▲ ${latest.label}`}
              </span>
            )}
          </div>
        </div>

        <div className="shrink-0">
          <div className="h-[22px] text-[11px] text-slate-500">{summaryHeader}</div>
          <div className="flex flex-col gap-[2px]">
            {rows.map((row) => (
              <div key={row.id} className="h-[26px] flex items-center">{summary(row)}</div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Plage de la periode (barre), valeur actuelle (point) et seuils, de 30 a 80 °C. */
function RangeBullet({ row, label }: { row: Row; label: string }) {
  const width = 140;
  const x = (celsius: number) => (Math.min(HEAT_MAX_C, Math.max(HEAT_MIN_C, celsius)) - HEAT_MIN_C) / (HEAT_MAX_C - HEAT_MIN_C) * width;
  return (
    <svg width={width} height={26} role="img" aria-label={label} className="block overflow-visible">
      <title>{label}</title>
      <path d={`M0 13H${width}`} className="text-white/[0.12]" stroke="currentColor" />
      <path d={`M${x(TEMP_WARN_C)} 5V21`} stroke="var(--warning)" strokeWidth={1.5} />
      <path d={`M${x(TEMP_CRIT_C)} 5V21`} stroke="var(--danger)" strokeWidth={1.5} />
      <rect x={x(row.low)} y={9} width={Math.max(3, x(row.peak) - x(row.low))} height={8} rx={2} className="text-slate-600" fill="currentColor" />
      <circle cx={x(row.now)} cy={13} r={4.5} className="text-slate-100" fill="currentColor" stroke="var(--surface-raised)" strokeWidth={2} />
    </svg>
  );
}

export default function TemperaturesPage() {
  const { t, lang } = useLang();
  const { theme } = useTheme();
  // Themes clairs (Releve, Titane) : les echelles de couleur s'y inversent.
  const light = theme === 'titane' || theme === 'releve';
  const [range, setRange] = useState<HistoryRange>('12h');

  const fetchFleet = useCallback(async () => {
    const res = await fetch('/api/miner/fleet');
    if (!res.ok) throw new Error('Fleet fetch failed');
    return await res.json() as FleetData;
  }, []);
  // Meme cache que le tableau de bord : la page s'affiche aussitot.
  const { data: fleetData } = useSmartPolling(fetchFleet, { intervalMs: 15_000, cacheKey: 'fleet' });
  const { history, stale } = useFleetHistory(range, MATRIX_POINTS);

  const fleet = useMemo(() => fleetData?.fleet ?? [], [fleetData]);
  const names = useMemo(() => distinctNames(fleet), [fleet]);

  const rows: Row[] = useMemo(() => {
    const current = new Map(fleet.map((m) => [m.id, m.online ? m.latest?.tempAvg || 0 : 0]));
    return (history?.miners ?? [])
      .filter((m) => present(m.temp).length > 0)
      .map((m) => {
        const values = present(m.temp);
        const mean = meanOf(m.temp) as number;
        let lastIndex = m.temp.length - 1;
        while (lastIndex >= 0 && m.temp[lastIndex] == null) lastIndex -= 1;
        const last = m.temp[lastIndex] as number;
        const peak = Math.max(...values);
        return {
          id: m.id,
          name: names.get(m.id) ?? m.name,
          temps: m.temp,
          mean,
          low: Math.min(...values),
          peak,
          peakIndex: m.temp.indexOf(peak),
          now: current.get(m.id) || last,
          deviationNow: last - mean,
        };
      })
      .sort((a, b) => b.now - a.now || b.peak - a.peak);
  }, [history, fleet, names]);

  const rangeOption = RANGE_OPTIONS.find((option) => option.id === range) ?? RANGE_OPTIONS[2];
  const rangeText = t(rangeOption.fr, rangeOption.en);
  const onlineTemps = fleet.filter((m) => m.online && (m.latest?.tempAvg || 0) > 0).map((m) => m.latest?.tempAvg || 0);
  const nowMax = onlineTemps.length ? Math.max(...onlineTemps) : null;
  const hottestNow = fleet.filter((m) => m.online && m.latest?.tempAvg === nowMax).map((m) => names.get(m.id) ?? m.name);
  const peakRow = rows.length ? rows.reduce((a, b) => (b.peak > a.peak ? b : a)) : null;
  const margin = peakRow ? TEMP_WARN_C - peakRow.peak : null;
  const hotNow = onlineTemps.filter((temp) => temp >= TEMP_WARN_C).length;

  const markers = (history?.events ?? []).map((event) => ({
    ts: event.ts,
    label: `${clockLabel(event.ts, lang, isLongRange(range))} · ${eventLabel(event, t)}`,
    title: `${clockLabel(event.ts, lang, isLongRange(range))} · ${eventLabel(event, t)}\n${event.minerIds.map((id, i) => names.get(id) ?? event.miners[i]).join(', ')}`,
  }));

  // Lecture : ce qui a change, dit en phrases, a partir des memes chiffres.
  const reading: string[] = [];
  if (history && rows.length) {
    const cooled = rows.filter((row) => row.deviationNow <= -3);
    const warmed = rows.filter((row) => row.deviationNow >= 3);
    if (cooled.length === 1) {
      const [row] = cooled;
      reading.push(t(
        `${row.name} est plus froid que d’habitude : ${(-row.deviationNow).toFixed(1)} °C sous sa moyenne.`,
        `${row.name} is cooler than usual: ${(-row.deviationNow).toFixed(1)} °C below its average.`,
      ));
    } else if (cooled.length > 1) {
      const coldest = cooled.reduce((a, b) => (b.deviationNow < a.deviationNow ? b : a));
      const least = Math.min(...cooled.map((row) => -row.deviationNow));
      reading.push(t(
        `${cooled.length} mineurs sont plus froids que d’habitude : de ${least.toFixed(1)} à ${(-coldest.deviationNow).toFixed(1)} °C sous leur moyenne (${coldest.name} le plus marqué).`,
        `${cooled.length} miners are cooler than usual: ${least.toFixed(1)} to ${(-coldest.deviationNow).toFixed(1)} °C below average (${coldest.name} the most).`,
      ));
    }
    if (warmed.length) {
      const hottest = warmed.reduce((a, b) => (b.deviationNow > a.deviationNow ? b : a));
      reading.push(warmed.length === 1
        ? t(
          `${hottest.name} chauffe plus que d’habitude : ${hottest.deviationNow.toFixed(1)} °C au-dessus de sa moyenne.`,
          `${hottest.name} runs hotter than usual: ${hottest.deviationNow.toFixed(1)} °C above its average.`,
        )
        : t(
          `${warmed.length} mineurs chauffent plus que d’habitude, jusqu’à ${hottest.deviationNow.toFixed(1)} °C au-dessus de leur moyenne (${hottest.name}).`,
          `${warmed.length} miners run hotter than usual, up to ${hottest.deviationNow.toFixed(1)} °C above average (${hottest.name}).`,
        ));
    }
    if (!cooled.length && !warmed.length) {
      reading.push(t(
        'Températures stables : aucun mineur ne s’écarte de plus de 3 °C de sa moyenne sur la période.',
        'Stable temperatures: no miner strays more than 3 °C from its average over the period.',
      ));
    }
    if (peakRow && margin !== null) {
      reading.push(margin > 0
        ? t(
          `Pic de la période : ${peakRow.peak.toFixed(0)} °C sur ${peakRow.name} (${bucketLabel(history, peakRow.peakIndex, lang)}), ${margin.toFixed(0)} °C sous le seuil d’attention.`,
          `Peak of the period: ${peakRow.peak.toFixed(0)} °C on ${peakRow.name} (${bucketLabel(history, peakRow.peakIndex, lang)}), ${margin.toFixed(0)} °C below the watch threshold.`,
        )
        : t(
          `Pic de la période : ${peakRow.peak.toFixed(0)} °C sur ${peakRow.name} (${bucketLabel(history, peakRow.peakIndex, lang)}), au-delà du seuil d’attention de ${TEMP_WARN_C} °C.`,
          `Peak of the period: ${peakRow.peak.toFixed(0)} °C on ${peakRow.name} (${bucketLabel(history, peakRow.peakIndex, lang)}), past the ${TEMP_WARN_C} °C watch threshold.`,
        ));
    }
    const lastEvent = history.events[history.events.length - 1];
    if (lastEvent) {
      reading.push(t(
        `Dernier réglage : ${clockLabel(lastEvent.ts, lang, isLongRange(range))} · ${eventLabel(lastEvent, t)}.`,
        `Last change: ${clockLabel(lastEvent.ts, lang, isLongRange(range))} · ${eventLabel(lastEvent, t)}.`,
      ));
    }
  }

  const heatTicks = [30, 40, 50, 60, 70, 80];
  const noData = t('Pas de mesure', 'No data');

  return (
    <>
      <Head>
        <title>{`${t('Températures', 'Temperatures')} · FindMyMiners`}</title>
      </Head>

      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <div className="flex items-center gap-2">
            <span className="kicker-sm">{t('Période', 'Period')}</span>
            <div className="flex items-center rounded border border-white/10 overflow-hidden" role="group" aria-label={t('Période de la matrice', 'Matrix period')}>
              {RANGE_OPTIONS.filter((option) => RANGES.includes(option.id)).map((option) => (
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
          <span className="inline-flex items-center gap-3 text-[12px] text-slate-400">
            <span className="inline-flex items-center gap-1.5"><TriangleAlert className="w-3.5 h-3.5" style={{ color: 'var(--warning)' }} aria-hidden="true" />{TEMP_WARN_C} °C {t('attention', 'watch')}</span>
            <span className="inline-flex items-center gap-1.5"><OctagonAlert className="w-3.5 h-3.5" style={{ color: 'var(--danger)' }} aria-hidden="true" />{TEMP_CRIT_C} °C {t('critique', 'critical')}</span>
          </span>
          <Link href="/dashboard" className="focus-ring ml-auto text-[11px] uppercase font-semibold text-btc-500 hover:text-white transition-colors">
            ← {t('Tableau de bord', 'Dashboard')}
          </Link>
        </div>

        <section className="grid grid-cols-2 lg:grid-cols-5 gap-4 stagger" aria-label={t('Repères de température', 'Temperature figures')}>
          <div className="kpi-card nova-glass p-5">
            <div className="kicker">{t('Moyenne flotte', 'Fleet average')}</div>
            <div className="num-hero mt-4 flex items-baseline gap-1.5">{onlineTemps.length ? (onlineTemps.reduce((s, v) => s + v, 0) / onlineTemps.length).toFixed(1) : '—'}<span className="num-hero-unit">°C</span></div>
            <div className="mt-2 text-[12px] text-slate-500">{t(`${onlineTemps.length} mineurs, maintenant`, `${onlineTemps.length} miners, now`)}</div>
          </div>
          <div className="kpi-card nova-glass p-5">
            <div className="kicker">{t('Plus chaud', 'Hottest')}</div>
            <div className="num-hero mt-4 flex items-baseline gap-1.5">{nowMax !== null ? nowMax.toFixed(1) : '—'}<span className="num-hero-unit">°C</span></div>
            <div className="mt-2 text-[12px] text-slate-500 truncate" title={hottestNow.join(', ')}>{hottestNow.join(', ') || '—'}</div>
          </div>
          <div className="kpi-card nova-glass p-5">
            <div className="kicker">{t(`Pic sur ${rangeText}`, `Peak over ${rangeText}`)}</div>
            <div className="num-hero mt-4 flex items-baseline gap-1.5">{peakRow ? peakRow.peak.toFixed(0) : '—'}<span className="num-hero-unit">°C</span></div>
            <div className="mt-2 text-[12px] text-slate-500 truncate">{peakRow && history ? `${peakRow.name} · ${bucketLabel(history, peakRow.peakIndex, lang)}` : '—'}</div>
          </div>
          <div className="kpi-card nova-glass p-5">
            <div className="kicker">{t(`Marge avant ${TEMP_WARN_C} °C`, `Margin to ${TEMP_WARN_C} °C`)}</div>
            <div className={`num-hero mt-4 flex items-baseline gap-1.5 ${margin !== null && margin <= 2 ? 'text-amber-400' : ''}`}>{margin !== null ? Math.abs(margin).toFixed(0) : '—'}<span className="num-hero-unit">°C</span></div>
            <div className={`mt-2 text-[12px] ${margin !== null && margin < 0 ? 'text-amber-400' : 'text-slate-500'}`}>
              {margin !== null && margin < 0
                ? t('au-dessus du seuil, au pire de la période', 'over the threshold, at the worst point')
                : t('au plus près sur la période', 'closest over the period')}
            </div>
          </div>
          <div className="kpi-card nova-glass p-5 col-span-2 lg:col-span-1">
            <div className="kicker">{t(`À ${TEMP_WARN_C} °C ou plus`, `At ${TEMP_WARN_C} °C or more`)}</div>
            <div className={`num-hero mt-4 flex items-baseline gap-1.5 ${hotNow > 0 ? 'text-amber-400' : ''}`}>{hotNow}<span className="num-hero-unit">/ {onlineTemps.length}</span></div>
            <div className="mt-2 text-[12px] text-slate-500">{t('mineurs, maintenant', 'miners, now')}</div>
          </div>
        </section>

        <section className="nova-glass p-5" aria-label={t('Température des puces', 'Chip temperature')}>
          <div className="flex flex-wrap items-end gap-x-6 gap-y-3 mb-4">
            <div>
              <div className="kicker">{t('Matrice thermique', 'Heat matrix')} · {rangeText}</div>
              <h2 className="panel-title">{t('Température des puces', 'Chip temperature')}</h2>
              <div className="mt-1 text-[12px] text-slate-500">
                {t('Une case par tranche de temps', 'One cell per time slice')}
                {/* Sans survol possible (ecran tactile), la case se touche. */}
                <span className="[@media(hover:none)]:hidden">{t(' · survolez une case pour sa valeur', ' · hover a cell for its value')}</span>
                <span className="hidden [@media(hover:none)]:inline">{t(' · touchez une case pour sa valeur', ' · tap a cell for its value')}</span>
              </div>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-5 text-[11px] text-slate-500">
              <div aria-hidden="true">
                <div className="w-[220px] h-2.5 rounded-sm" style={{ background: heatGradient(light) }} />
                <div className="relative w-[220px] h-4 tabular-nums">
                  {heatTicks.map((v) => (
                    <span key={v} className="absolute top-0.5 -translate-x-1/2" style={{ left: `${((v - HEAT_MIN_C) / (HEAT_MAX_C - HEAT_MIN_C)) * 100}%` }}>{v}</span>
                  ))}
                </div>
              </div>
              <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded-[3px] border border-white/10" aria-hidden="true" />{noData}</span>
            </div>
          </div>
          {!history ? (
            <div className="nova-shimmer rounded bg-white/[0.02] h-[300px]" />
          ) : !rows.length ? (
            <div className="py-16 text-center text-xs text-slate-500">{t('Pas encore de mesure de température sur cette période.', 'No temperature reading over this period yet.')}</div>
          ) : (
            <div className={`transition-opacity ${stale ? 'opacity-50' : ''}`}>
              <HeatMatrix
                history={history}
                rows={rows}
                color={(_, value) => heatColor(value, light)}
                cellTitle={(row, i) => `${row.name} · ${bucketLabel(history, i, lang)} · ${row.temps[i] == null ? noData : `${(row.temps[i] as number).toFixed(1)} °C`}`}
                summaryHeader={
                  <div className="grid grid-cols-[88px_76px] sm:grid-cols-[88px_140px_76px] gap-3">
                    <span className="text-right">{t('Maintenant', 'Now')}</span>
                    <span className="hidden sm:block">{t('Plage · 30 à 80 °C', 'Range · 30 to 80 °C')}</span>
                    <span className="text-right">{t(`Marge ${TEMP_WARN_C} °C`, `Margin ${TEMP_WARN_C} °C`)}</span>
                  </div>
                }
                summary={(row) => {
                  const rowMargin = TEMP_WARN_C - row.peak;
                  return (
                    // Sous 640 px, la jauge « Plage » cède sa place aux cases.
                    <div className="grid grid-cols-[88px_76px] sm:grid-cols-[88px_140px_76px] gap-3 items-center tabular-nums text-[13px]">
                      <span className="text-right"><TempValue celsius={row.now} decimals={1} /></span>
                      <span className="hidden sm:block">
                        <RangeBullet row={row} label={t(`${row.name} : de ${row.low.toFixed(0)} à ${row.peak.toFixed(0)} °C sur la période, ${row.now.toFixed(1)} °C maintenant`, `${row.name}: ${row.low.toFixed(0)} to ${row.peak.toFixed(0)} °C over the period, ${row.now.toFixed(1)} °C now`)} />
                      </span>
                      <span className={`text-right ${rowMargin <= 2 ? 'font-bold text-amber-400' : 'text-slate-300'}`}>
                        {rowMargin <= 2 && <TriangleAlert className="inline w-3 h-3 mr-1 -mt-0.5" style={{ color: 'var(--warning)' }} aria-hidden="true" />}
                        {rowMargin.toFixed(0)} °C
                      </span>
                    </div>
                  );
                }}
                gapLabel={noData}
                markers={markers}
                lang={lang}
              />
            </div>
          )}
        </section>

        <section className="nova-glass p-5" aria-label={t('Écart à sa propre moyenne', 'Deviation from its own average')}>
          <div className="flex flex-wrap items-end gap-x-6 gap-y-3 mb-4">
            <div>
              <div className="kicker">{t('Variations', 'Changes')} · {rangeText}</div>
              <h2 className="panel-title">{t('Écart à sa propre moyenne', 'Deviation from its own average')}</h2>
              <div className="mt-1 text-[12px] text-slate-500">{t('Révèle ce qui change, même sur un mineur froid', 'Shows what changes, even on a cool miner')}</div>
            </div>
            <div className="ml-auto text-[11px] text-slate-500" aria-hidden="true">
              <div className="w-[220px] h-2.5 rounded-sm" style={{ background: deviationGradient(light) }} />
              <div className="relative w-[220px] h-4 tabular-nums">
                <span className="absolute top-0.5 left-0">−{DEVIATION_SPAN_C} · {t('plus froid', 'cooler')}</span>
                <span className="absolute top-0.5 left-1/2 -translate-x-1/2">0</span>
                <span className="absolute top-0.5 right-0">{t('plus chaud', 'warmer')} · +{DEVIATION_SPAN_C}</span>
              </div>
            </div>
          </div>
          {history && rows.length > 0 && (
            <div className={`transition-opacity ${stale ? 'opacity-50' : ''}`}>
              <HeatMatrix
                history={history}
                rows={rows}
                color={(row, value) => deviationColor(value - row.mean, light)}
                cellTitle={(row, i) => {
                  const value = row.temps[i];
                  if (value == null) return `${row.name} · ${bucketLabel(history, i, lang)} · ${noData}`;
                  const delta = value - row.mean;
                  return `${row.name} · ${bucketLabel(history, i, lang)} · ${delta >= 0 ? '+' : ''}${delta.toFixed(1)} °C ${t(`vs sa moyenne (${row.mean.toFixed(1)} °C)`, `vs its average (${row.mean.toFixed(1)} °C)`)}`;
                }}
                summaryHeader={<span className="block w-[88px] text-right">{t('Maintenant', 'Now')}</span>}
                summary={(row) => {
                  const delta = row.deviationNow;
                  const tone = delta <= -0.5 ? '#3987e5' : delta >= 0.5 ? '#df6247' : undefined;
                  return (
                    <span className="block w-[88px] text-right tabular-nums text-[13px] text-slate-300">
                      <span className="text-[10px] mr-1" style={{ color: tone }} aria-hidden="true">{delta <= -0.5 ? '▼' : delta >= 0.5 ? '▲' : '≈'}</span>
                      {delta >= 0 ? '+' : ''}{delta.toFixed(1)} °C
                    </span>
                  );
                }}
                gapLabel={noData}
                markers={markers}
                lang={lang}
              />
            </div>
          )}
          {reading.length > 0 && (
            <div className="mt-4 p-4 rounded-md border border-white/[0.07] bg-white/[0.02]">
              <div className="kicker-sm">{t('Lecture', 'Reading')}</div>
              <ul className="mt-2 space-y-1.5 text-[13px] leading-relaxed text-slate-300 list-disc pl-5">
                {reading.map((line) => <li key={line}>{line}</li>)}
              </ul>
            </div>
          )}
        </section>

        <p className="text-[12px] text-slate-500">
          {t(
            `Mineurs triés par température actuelle. Une seule échelle pour toute l’appli : ${TEMP_WARN_C} °C attention, ${TEMP_CRIT_C} °C critique. Le seuil des notifications se règle à part, dans Paramètres.`,
            `Miners sorted by current temperature. One scale across the app: ${TEMP_WARN_C} °C watch, ${TEMP_CRIT_C} °C critical. The notification threshold is set separately, in Settings.`,
          )}
        </p>
      </div>
    </>
  );
}
