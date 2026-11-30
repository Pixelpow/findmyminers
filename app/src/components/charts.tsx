/**
 * Graphiques de lecture : courbes dans le temps (trous de mesure, seuils,
 * reperes d'evenements) et mini-courbes de tableau.
 *
 * Dessines en SVG a la largeur reelle du conteneur : un trait reste a 2 px,
 * les libelles restent du texte HTML net, et un trou de mesure reste un trou
 * au lieu d'etre comble par une droite. Les couleurs viennent du theme
 * (classes Tailwind et variables CSS), jamais de valeurs en dur.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { num } from '@/lib/format';
import { createPortal } from 'react-dom';
import { CircleCheck, OctagonAlert, TriangleAlert } from 'lucide-react';
import { useT, type Lang } from '@/lib/i18n';
import { TEMP_TEXT, tempLevel } from '@/lib/temperature';

/** Largeur rendue d'un element, suivie au redimensionnement. */
export function useElementWidth<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    // Le premier rappel arrive des l'observation : pas de mesure a part.
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Texte qu'un element montre au survol : son `title`, ou le <title> d'un dessin SVG. */
function hoverText(element: Element): string | null {
  return element.getAttribute('title')
    || (element instanceof SVGElement ? element.querySelector(':scope > title')?.textContent : null)
    || null;
}

type TouchTip = { text: string; anchor: Element; rect: DOMRect; zone: HTMLElement };

/**
 * Valeurs lisibles au doigt. Une infobulle native (`title`) ne s'ouvre qu'au
 * survol de la souris, jamais sur un telephone. Poses sur une zone (graphique,
 * matrice), ces gestionnaires montrent au toucher le meme texte dans une
 * petite bulle au-dessus de l'element touche, qui prend le relief du survol
 * (attribut `data-tip`). Un toucher ailleurs, un defilement ou Echap la
 * referment. La souris n'est pas concernee : le survol reste natif.
 */
export function useTouchTips() {
  const [tip, setTip] = useState<TouchTip | null>(null);
  const pointer = useRef('mouse');
  const bubble = useRef<HTMLDivElement | null>(null);
  const close = useCallback(() => setTip(null), []);

  useEffect(() => {
    if (!tip) return;
    tip.anchor.setAttribute('data-tip', '');
    // Hors de la zone, un toucher la referme ; dedans, le clic decide (une
    // autre tranche : la bulle la suit).
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node && tip.zone.contains(event.target))) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    // Bulle fixe a l'ecran : un defilement (page, matrice) ou un
    // redimensionnement l'eloignerait de sa tranche.
    document.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      tip.anchor.removeAttribute('data-tip');
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [tip, close]);

  // Au-dessus de l'element, que le doigt cache ; en dessous faute de place.
  // Placee avant l'affichage : pas de saut.
  useLayoutEffect(() => {
    const element = bubble.current;
    if (!tip || !element) return;
    const edge = 8;
    const { rect } = tip;
    const { offsetWidth: w, offsetHeight: h } = element;
    const left = Math.min(Math.max(edge, rect.left + rect.width / 2 - w / 2), document.documentElement.clientWidth - edge - w);
    const above = rect.top - edge - h;
    const top = above >= edge ? above : Math.min(rect.bottom + edge, window.innerHeight - edge - h);
    element.style.left = `${left}px`;
    element.style.top = `${Math.max(edge, top)}px`;
  }, [tip]);

  const handlers = {
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      pointer.current = event.pointerType;
    },
    onClick: (event: React.MouseEvent<HTMLElement>) => {
      const zone = event.currentTarget;
      if (pointer.current !== 'mouse') {
        for (let element = event.target as Element | null; element && zone.contains(element); element = element.parentElement) {
          const text = hoverText(element);
          if (!text) continue;
          // Le toucher montre la valeur, sans aller jusqu'a la ligne du
          // tableau, qui ouvrirait la fiche du mineur.
          event.stopPropagation();
          setTip({ text, anchor: element, rect: element.getBoundingClientRect(), zone });
          return;
        }
      }
      close();
    },
  };

  // Premiere ligne (l'heure) en retrait, les valeurs en clair.
  const [head, ...lines] = tip ? tip.text.split('\n') : [];
  const node = tip ? createPortal(
    <div
      ref={bubble}
      className="fixed z-[45] w-max max-w-[min(16rem,calc(100vw-16px))] px-2.5 py-1.5 rounded-md border font-sans text-[12.5px] leading-snug tabular-nums whitespace-pre-line pointer-events-none shadow-[0_10px_28px_-8px_rgba(0,0,0,0.6)]"
      style={{ background: 'var(--surface-raised)', borderColor: 'var(--border-2)', color: 'var(--text-strong)' }}
    >
      {lines.length ? (
        <>
          <div style={{ color: 'var(--muted)' }}>{head}</div>
          <div>{lines.join('\n')}</div>
        </>
      ) : head}
    </div>,
    // Dans la racine de l'app : ses polices, et aucun conteneur defilant
    // pour la rogner.
    document.querySelector('.fmm-root') ?? document.body,
  ) : null;

  return [handlers, node] as const;
}

type Point = { x: number; y: number } | null;

/** Trace coupe a chaque trou ; un point isole reste visible (bout arrondi). */
function linePath(points: Point[]): string {
  let d = '';
  points.forEach((point, i) => {
    if (!point) return;
    const previous = points[i - 1];
    const next = points[i + 1];
    d += `${previous ? 'L' : 'M'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`;
    if (!previous && !next) d += 'l0.01 0';
  });
  return d;
}

/** Aire sous la courbe, morceau par morceau entre les trous. */
function areaPath(points: Point[], baseY: number): string {
  let d = '';
  let run: { x: number; y: number }[] = [];
  const flush = () => {
    if (run.length > 1) {
      d += `M${run[0].x.toFixed(1)} ${baseY.toFixed(1)}`
        + run.map((p) => `L${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('')
        + `L${run[run.length - 1].x.toFixed(1)} ${baseY.toFixed(1)}Z`;
    }
    run = [];
  };
  for (const point of points) {
    if (point) run.push(point);
    else flush();
  }
  flush();
  return d;
}

const HOUR = 3_600_000;

/** Graduations horaires rondes, alignees sur l'heure locale. */
function timeTicks(start: number, end: number, lang: Lang) {
  const span = end - start;
  // 30 jours et « Tout » : une graduation par semaine, puis par mois environ.
  const step = span <= 2 * HOUR ? 15 * 60_000
    : span <= 8 * HOUR ? HOUR
      : span <= 14 * HOUR ? 2 * HOUR
        : span <= 30 * HOUR ? 4 * HOUR
          : span <= 8 * 24 * HOUR ? 24 * HOUR
            : span <= 45 * 24 * HOUR ? 7 * 24 * HOUR
              : span <= 200 * 24 * HOUR ? 30 * 24 * HOUR
                : 91 * 24 * HOUR;
  const offset = -new Date(start).getTimezoneOffset() * 60_000;
  const first = Math.ceil((start + offset) / step) * step - offset;
  const locale = lang === 'fr' ? 'fr-FR' : 'en-GB';
  const ticks: Array<{ ts: number; label: string }> = [];
  for (let ts = first; ts <= end; ts += step) {
    const date = new Date(ts);
    ticks.push({
      ts,
      label: step > 24 * HOUR
        ? date.toLocaleDateString(locale, { day: 'numeric', month: 'short' })
        : step === 24 * HOUR
          ? date.toLocaleDateString(locale, { weekday: 'short', day: 'numeric' })
          : date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }),
    });
  }
  return ticks;
}

export type ChartSeries = { id: string; values: (number | null)[]; emphasis?: boolean };
export type ChartThreshold = { value: number; label: string; tone: 'warning' | 'danger' };
export type ChartMarker = { ts: number; label: string; title: string };

type TimeChartProps = {
  buckets: number[];
  bucketMs: number;
  /** Les series discretes d'abord ; celle mise en avant (`emphasis`) est tracee en dernier. */
  series: ChartSeries[];
  yMax: number;
  yTicks: number[];
  yMin?: number;
  /** Aire sous la serie mise en avant. */
  area?: boolean;
  thresholds?: ChartThreshold[];
  markers?: ChartMarker[];
  height?: number;
  /** Valeur affichee au bout de la serie mise en avant. */
  endLabel?: string;
  /** Infobulle d'une tranche (survol, ou toucher sur ecran tactile). */
  columnTitle: (index: number) => string;
  gapLabel: string;
  ariaLabel: string;
  lang: Lang;
};

const MARGIN = { left: 40, right: 64, top: 24, bottom: 24 };

export function TimeChart({
  buckets,
  bucketMs,
  series,
  yMax,
  yTicks,
  yMin = 0,
  area = false,
  thresholds = [],
  markers = [],
  height = 220,
  endLabel,
  columnTitle,
  gapLabel,
  ariaLabel,
  lang,
}: TimeChartProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [tipHandlers, tipBubble] = useTouchTips();
  const ready = width > MARGIN.left + MARGIN.right + 60 && buckets.length > 1 && yMax > yMin;

  let body: React.ReactNode = null;
  if (ready) {
    const start = buckets[0];
    const end = buckets[buckets.length - 1] + bucketMs;
    const plotW = width - MARGIN.left - MARGIN.right;
    const plotH = height - MARGIN.top - MARGIN.bottom;
    const right = MARGIN.left + plotW;
    const bottom = MARGIN.top + plotH;
    const X = (ts: number) => MARGIN.left + ((ts - start) / (end - start)) * plotW;
    const Y = (value: number) => MARGIN.top + (1 - (Math.min(yMax, Math.max(yMin, value)) - yMin) / (yMax - yMin)) * plotH;
    const center = (i: number) => X(buckets[i] + bucketMs / 2);
    const toPoints = (values: (number | null)[]): Point[] => values.map((value, i) => (value == null ? null : { x: center(i), y: Y(value) }));

    // Tranches sans aucune mesure, regroupees en bandes.
    const gaps: Array<[number, number]> = [];
    let open = -1;
    buckets.forEach((_, i) => {
      const empty = series.every((s) => s.values[i] == null);
      if (empty && open < 0) open = i;
      if (!empty && open >= 0) { gaps.push([open, i]); open = -1; }
    });
    if (open >= 0) gaps.push([open, buckets.length]);
    const gapX = (index: number) => (index >= buckets.length ? right : X(buckets[index]));

    const lead = series.find((s) => s.emphasis);
    const muted = series.filter((s) => s !== lead);
    const leadPoints = lead ? toPoints(lead.values) : [];
    let lastIndex = lead ? lead.values.length - 1 : -1;
    while (lastIndex >= 0 && lead?.values[lastIndex] == null) lastIndex -= 1;
    const lastPoint = lastIndex >= 0 ? leadPoints[lastIndex] : null;

    const visibleMarkers = markers.filter((m) => m.ts >= start && m.ts <= end).sort((a, b) => a.ts - b.ts);
    const latestMarker = visibleMarkers[visibleMarkers.length - 1];
    // Son libelle part a gauche du losange s'il est dans la partie droite, et
    // se coupe (…) au bord du graphique au lieu de deborder sur telephone.
    const latestX = latestMarker ? X(latestMarker.ts) : 0;
    const latestOnLeft = latestX > MARGIN.left + plotW * 0.6;
    // Une graduation sur deux (ou trois) quand elles se serrent : l'ecart se
    // mesure a la derniere gardee, sinon un graphique etroit (telephone) n'en
    // gardait qu'une seule.
    const ticks: Array<{ ts: number; label: string }> = [];
    for (const tick of timeTicks(start, end, lang)) {
      const kept = ticks[ticks.length - 1];
      if (!kept || X(tick.ts) - X(kept.ts) >= 44) ticks.push(tick);
    }

    body = (
      <>
        <svg width={width} height={height} className="block overflow-visible" role="img" aria-label={ariaLabel}>
          {gaps.length > 0 && (
            <path
              className="text-white/[0.035]"
              fill="currentColor"
              d={gaps.map(([a, b]) => `M${gapX(a).toFixed(1)} ${MARGIN.top}H${gapX(b).toFixed(1)}V${bottom}H${gapX(a).toFixed(1)}Z`).join('')}
            />
          )}
          <path
            className="text-white/[0.06]"
            stroke="currentColor"
            fill="none"
            d={yTicks.filter((v) => v > yMin && v <= yMax).map((v) => `M${MARGIN.left} ${Y(v).toFixed(1)}H${right}`).join('')}
          />
          <path className="text-white/[0.16]" stroke="currentColor" fill="none" d={`M${MARGIN.left} ${bottom}H${right}`} />
          {thresholds.filter((th) => th.value > yMin && th.value < yMax).map((th) => (
            <path key={th.value} d={`M${MARGIN.left} ${Y(th.value).toFixed(1)}H${right}`} stroke={`var(--${th.tone})`} strokeWidth={1} fill="none" />
          ))}
          {visibleMarkers.map((marker) => (
            <path
              key={marker.ts}
              className="text-slate-400"
              stroke="currentColor"
              strokeOpacity={0.6}
              fill="none"
              d={`M${X(marker.ts).toFixed(1)} ${MARGIN.top - 6}V${bottom}`}
            />
          ))}
          {muted.map((s) => (
            <path
              key={s.id}
              className="text-slate-600"
              stroke="currentColor"
              strokeWidth={1.5}
              strokeLinejoin="round"
              strokeLinecap="round"
              fill="none"
              d={linePath(toPoints(s.values))}
            />
          ))}
          {lead && area && <path d={areaPath(leadPoints, bottom)} fill="var(--info)" fillOpacity={0.1} />}
          {lead && (
            <path d={linePath(leadPoints)} stroke="var(--info)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" fill="none" />
          )}
          {lastPoint && <circle cx={lastPoint.x} cy={lastPoint.y} r={4} fill="var(--info)" stroke="var(--surface-raised)" strokeWidth={2} />}
        </svg>

        <div className="absolute inset-0 pointer-events-none text-[11px] text-slate-500 tabular-nums">
          {yTicks.filter((v) => v >= yMin && v <= yMax).map((v) => (
            <span key={v} className="absolute -translate-y-1/2 whitespace-nowrap" style={{ top: Y(v), right: width - MARGIN.left + 6 }}>{v}</span>
          ))}
          {ticks.map((tick) => (
            <span key={tick.ts} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: X(tick.ts), top: bottom + 6 }}>{tick.label}</span>
          ))}
          {gaps.filter(([a, b]) => gapX(b) - gapX(a) >= 96).map(([a, b]) => (
            <span key={a} className="absolute -translate-y-1/2 text-center text-slate-400" style={{ left: gapX(a), width: gapX(b) - gapX(a), top: MARGIN.top + plotH / 2 }}>{gapLabel}</span>
          ))}
          {thresholds.filter((th) => th.value > yMin && th.value < yMax).map((th) => (
            <span
              key={th.value}
              className="absolute -translate-y-full mb-0.5 px-1 rounded flex items-center gap-1 whitespace-nowrap text-slate-400"
              style={{ left: MARGIN.left + 4, top: Y(th.value) - 1, background: 'color-mix(in srgb, var(--surface-raised) 85%, transparent)' }}
            >
              {th.tone === 'danger'
                ? <OctagonAlert className="w-3 h-3" style={{ color: 'var(--danger)' }} aria-hidden="true" />
                : <TriangleAlert className="w-3 h-3" style={{ color: 'var(--warning)' }} aria-hidden="true" />}
              {th.label}
            </span>
          ))}
          {latestMarker && (
            <span
              className={`absolute top-0 truncate text-slate-400 ${latestOnLeft ? '-translate-x-full pr-1.5' : 'pl-1.5'}`}
              style={{ left: latestX, maxWidth: latestOnLeft ? latestX : width - latestX }}
            >
              {latestMarker.label}
            </span>
          )}
          {/* Au doigt, une cible plus large que le losange de 8 px. */}
          {visibleMarkers.map((marker) => (
            <span
              key={marker.ts}
              title={marker.title}
              className="absolute w-2 h-2 rotate-45 -translate-x-1/2 bg-slate-400 pointer-events-auto data-tip:bg-slate-100 pointer-coarse:before:absolute pointer-coarse:before:-inset-2"
              style={{ left: X(marker.ts), top: MARGIN.top - 10 }}
            />
          ))}
          {lastPoint && endLabel && (
            <span className="absolute -translate-y-1/2 whitespace-nowrap text-[12px] font-semibold text-slate-200" style={{ left: lastPoint.x + 9, top: lastPoint.y }}>{endLabel}</span>
          )}
          {buckets.map((ts, i) => (
            <div
              key={ts}
              title={columnTitle(i)}
              className="absolute pointer-events-auto hover:bg-white/[0.04] after:absolute after:inset-y-0 after:left-1/2 after:w-px after:bg-slate-400/50 after:opacity-0 hover:after:opacity-100 data-tip:bg-white/[0.04] data-tip:after:opacity-100"
              style={{ left: X(ts), width: X(ts + bucketMs) - X(ts), top: MARGIN.top, bottom: MARGIN.bottom }}
            />
          ))}
        </div>
      </>
    );
  }

  return (
    <div ref={ref} className="relative" style={{ height }} {...tipHandlers}>
      {body}
      {tipBubble}
    </div>
  );
}

/**
 * Mini-courbe de tableau : la serie en gris, la periode en cours (derniere
 * portion continue) dans la couleur de donnee, un point au bout.
 */
export function Sparkline({
  values,
  width = 120,
  height = 24,
  min = 0,
  max,
  label,
}: {
  values: (number | null)[];
  width?: number;
  height?: number;
  min?: number;
  max?: number;
  label?: string;
}) {
  const list = values.filter((v): v is number => v != null);
  const top = max ?? Math.max(...list, 0) * 1.1;
  // Taille demandee, reduite a la place disponible (tuile etroite sur
  // telephone) sans deformer le trace.
  const fit = { viewBox: `0 0 ${width} ${height}`, style: { maxWidth: '100%', height: 'auto' } };
  if (list.length < 2 || !(top > min)) {
    return (
      <svg width={width} height={height} {...fit} aria-hidden="true">
        <path d={`M2 ${height - 3}H${width - 2}`} className="text-white/[0.1]" stroke="currentColor" />
      </svg>
    );
  }
  const x = (i: number) => 2 + (i / Math.max(1, values.length - 1)) * (width - 4);
  const y = (v: number) => 2 + (1 - (Math.min(top, Math.max(min, v)) - min) / (top - min)) * (height - 4);
  const points: Point[] = values.map((v, i) => (v == null ? null : { x: x(i), y: y(v) }));
  let last = values.length - 1;
  while (last > 0 && values[last] == null) last -= 1;
  let first = last;
  while (first > 0 && values[first - 1] != null) first -= 1;
  const tail = points.map((p, i) => (i >= first && i <= last ? p : null));
  const end = points[last];
  return (
    <svg width={width} height={height} {...fit} className="block overflow-visible" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <path d={linePath(points)} className="text-slate-600" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" fill="none" />
      <path d={linePath(tail)} stroke="var(--info)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" fill="none" />
      {end && <circle cx={end.x} cy={end.y} r={2.75} fill="var(--info)" />}
    </svg>
  );
}

/** Temperature avec son icone d'etat : jamais la couleur seule. */
export function TempValue({ celsius, decimals = 0, className = '' }: { celsius: number | null | undefined; decimals?: number; className?: string }) {
  const t = useT();
  if (celsius == null || !(celsius > 0)) return <span className="text-slate-500">—</span>;
  const level = tempLevel(celsius);
  const Icon = level === 'crit' ? OctagonAlert : level === 'warn' ? TriangleAlert : CircleCheck;
  const label = level === 'crit' ? t('Température critique', 'Critical temperature')
    : level === 'warn' ? t('Température à surveiller', 'Temperature to watch')
      : t('Température normale', 'Normal temperature');
  const color = level === 'crit' ? 'var(--danger)' : level === 'warn' ? 'var(--warning)' : 'var(--success)';
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap ${TEMP_TEXT[level]} ${className}`}>
      <span role="img" aria-label={label} title={label} className="inline-flex">
        <Icon className="w-3.5 h-3.5 shrink-0" style={{ color }} aria-hidden="true" />
      </span>
      {num(celsius, decimals)} °C
    </span>
  );
}

/** Graduations rondes de `min` a un peu au-dessus de `max` (10 % d'air). */
export function niceScale(max: number, min = 0, count = 4): { top: number; ticks: number[] } {
  const target = min + Math.max(max - min, 1e-6) * 1.1;
  const raw = (target - min) / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? 10 * power;
  const top = Math.ceil(target / step) * step;
  const ticks: number[] = [];
  for (let v = Math.floor(min / step) * step; v <= top + step / 2; v += step) ticks.push(Number(v.toFixed(6)));
  return { top, ticks };
}
