/**
 * « Ce que chaque réglage a donné » : les réglages (fréquence / tension) que
 * ce mineur a connus ces quatorze derniers jours, classés du plus efficace au
 * moins efficace, d'après ses propres mesures.
 *
 * Lecture seule : le tableau ne change aucun réglage. Il dit lequel reprendre.
 */
import { useEffect, useState } from 'react';
import { useT } from '@/lib/i18n';
import { num } from '@/lib/format';
import type { TuningRow } from '@/lib/tuning-history';

type Payload = { days: number; rows: TuningRow[] };

function hoursLabel(hours: number, t: (fr: string, en: string) => string): string {
  if (hours >= 48) return t(`${Math.round(hours / 24)} j`, `${Math.round(hours / 24)} d`);
  return `${Math.round(hours)} h`;
}

export default function TuningHistory({ minerId }: { minerId: string }) {
  const t = useT();
  const [data, setData] = useState<Payload | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    // Pas de remise a zero ici : la fiche remonte ce composant a chaque mineur (key).
    let alive = true;
    void fetch(`/api/miner/tuning-history?id=${encodeURIComponent(minerId)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const json = await res.json() as Payload;
        if (alive) setData(json);
      })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [minerId]);

  if (failed || !data) return null;
  const { rows, days } = data;
  const best = rows.find((row) => row.best);
  const current = rows.find((row) => row.current);
  // Ce que le réglage actuel dépense de plus que le meilleur, pour un même travail.
  const extraPct = best && current && !current.best ? Math.round((current.jPerTh / best.jPerTh - 1) * 100) : 0;

  return (
    <section className="nova-glass p-5" aria-label={t('Ce que chaque réglage a donné', 'What each tuning delivered')}>
      <div className="kicker">{t(`Mesuré · ${days} derniers jours`, `Measured · last ${days} days`)}</div>
      <h3 className="panel-title">{t('Ce que chaque réglage a donné', 'What each tuning delivered')}</h3>
      <p className="mt-1 text-[12.5px] text-slate-500 max-w-[70ch]">
        {t(
          'Les réglages que ce mineur a réellement connus, du plus efficace au moins efficace. L’efficacité est l’électricité dépensée par unité de travail : plus le chiffre est bas, moins chaque hash coûte.',
          'The tunings this miner actually ran, most efficient first. Efficiency is the electricity spent per unit of work: the lower the figure, the cheaper each hash.',
        )}
      </p>

      {rows.length === 0 ? (
        <p className="mt-4 text-[13px] text-slate-400">
          {t(
            'Pas encore assez de mesures : il faut au moins une heure de minage avec un réglage pour le juger.',
            'Not enough measurements yet: a tuning needs at least one hour of mining to be judged.',
          )}
        </p>
      ) : (
        <>
          {rows.length === 1 && (
            <p className="mt-4 text-[13px] text-slate-400">
              {t(
                'Un seul réglage sur la période : rien à comparer pour l’instant. Essaie un autre palier quelques heures, il apparaîtra ici.',
                'Only one tuning over the period: nothing to compare yet. Try another tier for a few hours and it will show up here.',
              )}
            </p>
          )}
          {extraPct >= 3 && best && (
            <p className="mt-4 rounded-md border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2.5 text-[13px] text-amber-200">
              {t(
                `Le réglage actuel dépense ${extraPct} % d’électricité de plus par hash que ${best.frequencyMHz} MHz / ${best.coreVoltageMV} mV.`,
                `The current tuning spends ${extraPct}% more electricity per hash than ${best.frequencyMHz} MHz / ${best.coreVoltageMV} mV.`,
              )}
            </p>
          )}
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-[13px] font-mono">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-4 font-medium">{t('Réglage', 'Tuning')}</th>
                  <th className="py-2 pr-4 font-medium text-right">{t('Efficacité', 'Efficiency')}</th>
                  <th className="py-2 pr-4 font-medium text-right">Hashrate</th>
                  <th className="py-2 pr-4 font-medium text-right">{t('Conso', 'Power')}</th>
                  <th className="py-2 pr-4 font-medium text-right">{t('Temp.', 'Temp.')}</th>
                  <th className="py-2 font-medium text-right">{t('Durée', 'Time')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {rows.map((row) => (
                  <tr key={`${row.frequencyMHz}/${row.coreVoltageMV}`} className={row.current ? 'bg-white/[0.03]' : undefined}>
                    <td className="py-2.5 pr-4 text-slate-100 whitespace-nowrap">
                      {row.frequencyMHz} MHz / {row.coreVoltageMV} mV
                      {row.best && (
                        <span className="ml-2 font-sans text-[11px] font-semibold px-1.5 py-0.5 rounded border bg-emerald-500/10 text-emerald-400 border-emerald-500/20">
                          {t('le plus efficace', 'most efficient')}
                        </span>
                      )}
                      {row.current && (
                        <span className="ml-2 font-sans text-[11px] font-semibold px-1.5 py-0.5 rounded border bg-white/5 text-slate-300 border-white/15">
                          {t('actuel', 'current')}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 pr-4 text-right text-slate-100">{num(row.jPerTh, 1)} J/TH</td>
                    <td className="py-2.5 pr-4 text-right text-slate-300">{num(row.hashrateTHs, 2)} TH/s</td>
                    <td className="py-2.5 pr-4 text-right text-slate-300">{num(row.powerW, 0)} W</td>
                    <td className="py-2.5 pr-4 text-right text-slate-300">{num(row.tempAvg, 0)} °C</td>
                    <td className="py-2.5 text-right text-slate-400">{hoursLabel(row.hours, t)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
