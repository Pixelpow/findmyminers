import { Cpu } from 'lucide-react';
import { useT } from '@/lib/i18n';
import { fmtHash } from '@/lib/format';
import { Hint } from '@/components/ui';
import { TEMP_CRIT_C, TEMP_TEXT, tempLevel } from '@/lib/temperature';
import {
  analyseChips,
  ERROR_RATE_ALERT_PCT,
  ERROR_RATE_WARN_PCT,
  type ChipAnalysis,
  type ChipReport,
} from '@/lib/chip-health';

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

/**
 * Le travail de chaque puce : hashrate face a ce qu'elle devrait produire, ses
 * domaines, sa part des erreurs et sa temperature quand le firmware la donne.
 */
export function ChipPanel({ report, online }: { report: ChipReport | null | undefined; online: boolean }) {
  const t = useT();
  const analysis = analyseChips(report, TEMP_CRIT_C);
  const errorLabel = (level: ChipAnalysis['errorLevel']) => (
    level === 'high' ? t('trop élevé', 'too high')
      : level === 'warn' ? t('à surveiller', 'watch it')
        : level === 'ok' ? t('normal', 'normal') : ''
  );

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
          {analysis.chips.length > 0 ? (
            <ul className={`grid grid-cols-1 gap-3 ${analysis.chips.length > 1 ? '@md:grid-cols-2' : '@md:max-w-sm'} ${analysis.chips.length > 2 ? '@4xl:grid-cols-4' : ''}`}>
              {analysis.chips.map((chip) => {
                const level = chip.tempC !== undefined ? tempLevel(chip.tempC) : null;
                const domainMax = Math.max(...chip.domains.map((domain) => domain.ghs), 1);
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
                      <div className="mt-2">
                        <div className="flex items-end gap-1 h-6" role="img" aria-label={t(`Domaines : ${chip.domains.map((domain) => ghs(domain.ghs)).join(', ')}`, `Domains: ${chip.domains.map((domain) => ghs(domain.ghs)).join(', ')}`)}>
                          {chip.domains.map((domain, i) => (
                            <span
                              key={i}
                              title={`${t('Domaine', 'Domain')} ${i + 1} : ${ghs(domain.ghs)}`}
                              className={`flex-1 rounded-sm ${chip.weakDomains.includes(i) ? 'bg-amber-400' : 'bg-sky-400/50'}`}
                              style={{ height: `${Math.max(6, (domain.ghs / domainMax) * 100)}%` }}
                            />
                          ))}
                        </div>
                        <div className="mt-1 text-[11px] text-slate-500">
                          {chip.weakDomains.length
                            ? t(`Domaine ${chip.weakDomains.map((i) => i + 1).join(', ')} en retrait`, `Domain ${chip.weakDomains.map((i) => i + 1).join(', ')} lagging`)
                            : t(`${chip.domains.length} domaines réguliers`, `${chip.domains.length} even domains`)}
                        </div>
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
