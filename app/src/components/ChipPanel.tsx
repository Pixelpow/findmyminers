import { useState } from 'react';
import { AlertTriangle, Cpu } from 'lucide-react';
import { useLang, useT } from '@/lib/i18n';
import { fmtHash } from '@/lib/format';
import { Hint } from '@/components/ui';
import { useSmartPolling } from '@/lib/use-smart-polling';
import { clockLabel } from '@/lib/use-fleet-history';
import { TEMP_CRIT_C, TEMP_TEXT, tempLevel } from '@/lib/temperature';
import {
  analyseChips,
  ERROR_RATE_ALERT_PCT,
  ERROR_RATE_WARN_PCT,
  type ChipAnalysis,
  type ChipReport,
} from '@/lib/chip-health';

/** Releves de la derniere heure (/api/miner/chips). */
type ChipSample = { ts: number; chips: Array<{ h?: number; d?: number[]; t?: number }> };

const ERROR_TONE: Record<ChipAnalysis['errorLevel'], string> = {
  ok: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
  warn: 'bg-amber-500/10 text-amber-400 border-amber-500/25',
  high: 'bg-rose-500/10 text-rose-400 border-rose-500/25',
  unknown: 'bg-white/[0.03] text-slate-400 border-white/10',
};

/** Compteurs d'erreurs de ThorOS, dans l'ordre ou les lire. */
const COUNTER_LABELS: Array<[string, string, string]> = [
  ['hardware', 'Erreurs matérielles', 'Hardware errors'],
  ['nonceMismatch', 'Nonces incohérents', 'Nonce mismatches'],
  ['uartCrc', 'Liaison puce corrompue (CRC)', 'Corrupted chip link (CRC)'],
  ['queueDrop', 'Travaux perdus', 'Dropped jobs'],
  ['duplicate', 'Parts en double', 'Duplicate shares'],
  ['lowDiff', 'Parts trop faibles', 'Low-difficulty shares'],
  ['stale', 'Parts périmées', 'Stale shares'],
];

const ghs = (value: number) => fmtHash(value / 1000);

/** Dimensions du trace : l'echelle est etiree a la largeur de la cellule. */
const SPARK_W = 100;
const SPARK_H = 28;

/**
 * Une cellule de la puce : un domaine, sa valeur, sa part de l'attendu et sa
 * derniere heure. Au survol de la courbe, la valeur et l'heure du point vise
 * remplacent la valeur actuelle.
 */
function DomainCell({
  index,
  value,
  pct,
  weak,
  series,
  scale,
}: {
  index: number;
  value: number;
  pct?: number;
  weak: boolean;
  series: Array<{ ts: number; v: number }>;
  scale: { min: number; max: number } | null;
}) {
  const t = useT();
  const { lang } = useLang();
  const [hover, setHover] = useState<number | null>(null);
  const point = hover !== null ? series[hover] : null;
  const shown = point ? point.v : value;
  const span = scale ? Math.max(scale.max - scale.min, 1) : 1;
  const x = (i: number) => (series.length > 1 ? (i / (series.length - 1)) * SPARK_W : 0);
  const y = (v: number) => (scale ? SPARK_H - ((v - scale.min) / span) * (SPARK_H - 4) - 2 : SPARK_H / 2);
  const stroke = weak ? 'var(--accent-strong)' : 'var(--info)';

  return (
    <div
      className={`min-w-0 px-2.5 pt-2 pb-1.5 ${weak ? 'bg-amber-500/[0.06]' : 'bg-white/[0.03]'}`}
      aria-label={t(
        `Domaine ${index + 1} : ${ghs(value)}${pct !== undefined ? `, ${pct} % de l’attendu` : ''}`,
        `Domain ${index + 1}: ${ghs(value)}${pct !== undefined ? `, ${pct}% of expected` : ''}`,
      )}
    >
      <div className="flex items-baseline justify-between gap-1">
        <span className="text-[10.5px] uppercase tracking-wide text-slate-500">D{index + 1}</span>
        <span className="font-mono text-[13px] font-semibold text-slate-100 truncate">{ghs(shown)}</span>
      </div>
      <div className="flex items-center justify-between gap-1 text-[10.5px] text-slate-500 h-4">
        {point ? (
          <span>{clockLabel(point.ts, lang)}</span>
        ) : weak ? (
          <span className="inline-flex items-center gap-1 text-amber-400 font-semibold">
            <AlertTriangle className="w-3 h-3" aria-hidden="true" />{t('en retrait', 'lagging')}
          </span>
        ) : (
          <span>{pct !== undefined ? t(`${pct} % de l’attendu`, `${pct}% of expected`) : ''}</span>
        )}
      </div>
      {series.length > 1 && scale ? (
        <svg
          viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
          preserveAspectRatio="none"
          className="mt-1 block w-full h-7 cursor-crosshair"
          role="img"
          aria-label={t(
            `Dernière heure : de ${ghs(Math.min(...series.map((p) => p.v)))} à ${ghs(Math.max(...series.map((p) => p.v)))}`,
            `Last hour: from ${ghs(Math.min(...series.map((p) => p.v)))} to ${ghs(Math.max(...series.map((p) => p.v)))}`,
          )}
          onMouseMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
            setHover(Math.round(ratio * (series.length - 1)));
          }}
          onMouseLeave={() => setHover(null)}
        >
          <polyline
            points={series.map((p, i) => `${x(i).toFixed(2)},${y(p.v).toFixed(2)}`).join(' ')}
            fill="none"
            stroke={stroke}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
          {hover !== null && (
            <line x1={x(hover)} x2={x(hover)} y1={0} y2={SPARK_H} stroke="currentColor" className="text-slate-500" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          )}
        </svg>
      ) : (
        <div className="mt-1 h-7 flex items-center text-[10.5px] text-slate-600">{t('Courbe dans quelques minutes', 'Curve in a few minutes')}</div>
      )}
    </div>
  );
}

/**
 * Le travail de chaque puce : hashrate face a ce qu'elle devrait produire, ses
 * domaines (les zones de calcul que le firmware mesure separement) avec leur
 * derniere heure, sa part des erreurs et sa temperature quand le firmware la
 * donne.
 */
export function ChipPanel({ minerId, report, online }: { minerId: string; report: ChipReport | null | undefined; online: boolean }) {
  const t = useT();
  const analysis = analyseChips(report, TEMP_CRIT_C);
  const withDomains = Boolean(analysis?.chips.some((chip) => chip.domains.length));
  const { data: history } = useSmartPolling<{ samples: ChipSample[] }>(
    async () => {
      const res = await fetch(`/api/miner/chips?minerId=${encodeURIComponent(minerId)}`);
      if (!res.ok) throw new Error('Historique des puces indisponible');
      return res.json();
    },
    { intervalMs: 30_000, enabled: online && withDomains, cacheKey: `chips:${minerId}` },
  );
  const samples = history?.samples ?? [];

  const errorLabel = (level: ChipAnalysis['errorLevel']) => (
    level === 'high' ? t('trop élevé', 'too high')
      : level === 'warn' ? t('à surveiller', 'watch it')
        : level === 'ok' ? t('normal', 'normal') : ''
  );
  const chipCount = analysis?.chips.length ?? 0;
  const gridClass = withDomains
    ? `${chipCount > 1 ? '@2xl:grid-cols-2' : '@md:max-w-md'} ${chipCount > 2 ? '@6xl:grid-cols-4' : ''}`
    : `${chipCount > 1 ? '@md:grid-cols-2' : '@md:max-w-sm'} ${chipCount > 2 ? '@4xl:grid-cols-4' : ''}`;

  return (
    <section className="nova-glass p-5 @container" aria-label={t('Puces', 'Chips')}>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2 mb-4">
        <div>
          <div className="kicker">{t('Puces', 'Chips')}</div>
          <h2 className="panel-title">{t('Le travail de chaque puce', 'What each chip does')}</h2>
        </div>
        {analysis?.errorRatePct !== undefined && (
          <div className="ml-auto flex items-center gap-1.5 pb-0.5">
            <span className={`text-[12px] font-mono font-semibold border px-2 py-0.5 rounded ${ERROR_TONE[analysis.errorLevel]}`}>
              {t('Erreurs', 'Errors')} {analysis.errorRatePct.toFixed(1)} % · {errorLabel(analysis.errorLevel)}
            </span>
            <Hint>
              {t(
                `Part du hashrate que les puces calculent faux, d'après le firmware. Un peu d'erreurs est normal ; une fréquence poussée, une tension trop basse ou une alimentation faible les font monter. Repères de l'application : sous ${ERROR_RATE_WARN_PCT} % normal, jusqu'à ${ERROR_RATE_ALERT_PCT} % à surveiller, au-delà une alerte part.`,
                `Share of the hashrate the chips compute wrong, per the firmware. A few errors are normal; aggressive frequency, low voltage or a weak power supply raise them. App guide: under ${ERROR_RATE_WARN_PCT}% normal, up to ${ERROR_RATE_ALERT_PCT}% watch it, above that an alert goes out.`,
              )}
            </Hint>
          </div>
        )}
      </div>

      {!online ? (
        <p className="text-[13px] text-slate-500">{t('Le détail des puces revient avec le mineur en ligne.', 'Chip details come back when the miner is online.')}</p>
      ) : !analysis ? (
        <p className="text-[13px] text-slate-500">
          {t('Le firmware de ce mineur ne publie pas le détail par puce.', 'This miner’s firmware does not publish per-chip details.')}
        </p>
      ) : (
        <div className="space-y-4">
          {withDomains && (
            <p className="text-[12px] text-slate-500 -mt-1">
              {t(
                'Chaque puce répartit son calcul en domaines, mesurés séparément par le firmware : c’est le grain le plus fin disponible. Courbes sur la dernière heure, à la même échelle pour les domaines d’une puce.',
                'Each chip splits its work into domains, measured separately by the firmware: the finest grain available. Curves over the last hour, on one scale for the domains of a chip.',
              )}
            </p>
          )}
          {analysis.chips.length > 0 ? (
            <ul className={`grid grid-cols-1 gap-3 ${gridClass}`}>
              {analysis.chips.map((chip) => {
                const level = chip.tempC !== undefined ? tempLevel(chip.tempC) : null;
                const perDomain = report?.expectedPerChipGHs && chip.domains.length
                  ? report.expectedPerChipGHs / chip.domains.length
                  : undefined;
                const series = chip.domains.map((_, d) => samples
                  .map((sample) => ({ ts: sample.ts, v: sample.chips[chip.index]?.d?.[d] }))
                  .filter((point): point is { ts: number; v: number } => typeof point.v === 'number'));
                const values = series.flat().map((point) => point.v);
                const scale = values.length > 1
                  ? { min: Math.min(...values) * 0.97, max: Math.max(...values) * 1.03 }
                  : null;
                return (
                  <li
                    key={chip.index}
                    className={`rounded-md border px-3 py-3 ${chip.weak || chip.hot ? 'border-amber-500/30 bg-amber-500/[0.04]' : 'border-white/10 bg-white/[0.02]'}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-200">
                        <Cpu className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                        {t(`Puce ${chip.index + 1}`, `Chip ${chip.index + 1}`)}
                      </span>
                      {chip.tempC !== undefined && level && (
                        <span className={`font-mono text-[12.5px] ${TEMP_TEXT[level]}`}>{chip.tempC.toFixed(1)} °C</span>
                      )}
                    </div>

                    {chip.hot && chip.tempC !== undefined && (
                      <div className="mt-1 text-[11.5px] text-amber-400">
                        {chip.tempC >= TEMP_CRIT_C
                          ? t(`Au-dessus de ${TEMP_CRIT_C} °C`, `Above ${TEMP_CRIT_C} °C`)
                          : t('Nettement plus chaude que ses voisines', 'Clearly hotter than its neighbours')}
                      </div>
                    )}

                    {chip.hashrateGHs !== undefined && (
                      <div className="mt-2 flex items-baseline justify-between gap-2">
                        <span className="font-mono text-[15px] font-semibold text-slate-100">{ghs(chip.hashrateGHs)}</span>
                        {chip.ratio !== undefined && (
                          <span className={`text-[11.5px] ${chip.weak ? 'text-amber-400 font-semibold' : 'text-slate-500'}`}>
                            {t(`${Math.round(chip.ratio * 100)} % de l’attendu`, `${Math.round(chip.ratio * 100)}% of expected`)}
                          </span>
                        )}
                      </div>
                    )}

                    {chip.domains.length > 0 && (
                      <div className="mt-2 grid grid-cols-2 gap-0.5 rounded-md overflow-hidden border border-white/10 bg-white/10">
                        {chip.domains.map((domain, d) => (
                          <DomainCell
                            key={d}
                            index={d}
                            value={domain.ghs}
                            pct={perDomain ? Math.round((domain.ghs / perDomain) * 100) : undefined}
                            weak={chip.weakDomains.includes(d)}
                            series={series[d]}
                            scale={scale}
                          />
                        ))}
                      </div>
                    )}

                    {(chip.errorShare !== undefined || chip.errorRatePct !== undefined) && (
                      <div className="mt-2 text-[11.5px] text-slate-400">
                        {analysis.chips.length > 1 && chip.errorShare !== undefined
                          ? t(`${Math.round(chip.errorShare * 100)} % des erreurs`, `${Math.round(chip.errorShare * 100)}% of errors`)
                          : t('Erreurs', 'Errors')}
                        {chip.errorRatePct !== undefined && (
                          <span className={`font-mono ml-1 ${chip.errorRatePct >= ERROR_RATE_ALERT_PCT ? 'text-rose-400' : chip.errorRatePct >= ERROR_RATE_WARN_PCT ? 'text-amber-400' : 'text-slate-300'}`}>
                            ≈ {chip.errorRatePct.toFixed(1)} %
                          </span>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-[13px] text-slate-500">{t('Ce firmware ne mesure pas chaque puce, seulement ses erreurs.', 'This firmware does not measure each chip, only its errors.')}</p>
          )}

          {analysis.worstErrorChip !== undefined && (
            <p className="text-[12.5px] text-amber-300">
              {t(
                `La puce ${analysis.worstErrorChip + 1} fait l’essentiel des erreurs : si le taux monte, c’est elle qui limite le réglage.`,
                `Chip ${analysis.worstErrorChip + 1} makes most of the errors: if the rate climbs, it is the one limiting the tuning.`,
              )}
            </p>
          )}

          {report?.errorCounters && (
            <dl className="grid grid-cols-2 @md:grid-cols-4 gap-x-4 gap-y-2 text-[12px]">
              {COUNTER_LABELS.filter(([key]) => report.errorCounters?.[key] !== undefined).map(([key, fr, en]) => (
                <div key={key}>
                  <dt className="text-slate-500">{t(fr, en)}</dt>
                  <dd className={`font-mono ${report.errorCounters?.[key] ? 'text-amber-400' : 'text-slate-300'}`}>{report.errorCounters?.[key]}</dd>
                </div>
              ))}
            </dl>
          )}

          {report?.rejectReasons?.length ? (
            <p className="text-[12px] text-slate-500">
              {t('Parts rejetées depuis le démarrage', 'Rejected shares since boot')} :{' '}
              {report.rejectReasons.map((reason) => `${reason.message} ×${reason.count}`).join(', ')}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
