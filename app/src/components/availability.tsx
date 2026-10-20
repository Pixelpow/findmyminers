/**
 * Chronologie de disponibilite : une bande par mineur, tranche par tranche.
 *
 * Le hashrate cumule de la flotte dit « il manque 3 TH/s », pas qui manque ni
 * depuis quand. Ici chaque machine a sa ligne : elle minait, elle etait en
 * veille, elle ne repondait plus. Et quand plusieurs tombent dans la meme
 * tranche, c'est presque toujours une seule cause (courant, Wi-Fi) : la
 * chronologie le signale.
 */
import { useMemo } from 'react';
import { bucketLabel, clockLabel, isLongRange, type FleetHistory } from '@/lib/use-fleet-history';
import { useLang, useT } from '@/lib/i18n';
import { useTouchTips } from '@/components/charts';

export type Slot = 'mining' | 'idle' | 'offline' | 'nodata';

export type AvailabilityRow = {
  id: string;
  name: string;
  slots: Slot[];
  /** Part des tranches mesurees passees a miner, ou null sans mesure. */
  miningRatio: number | null;
  /** Debut de la panne en cours, ou null si le mineur repond. */
  offlineSince: number | null;
  /** La panne en cours a commence avant la periode affichee. */
  offlineBeforeRange: boolean;
};

export type GroupOutage = { index: number; miners: Array<{ id: string; name: string }> };

/**
 * Etat de chaque mineur dans chaque tranche :
 *  - mesure > 0 : il mine ;
 *  - mesure a 0 : il repond mais ne mine pas (veille, arret programme) ;
 *  - pas de mesure alors que d'autres en ont : il ne repondait plus ;
 *  - personne n'a de mesure : l'application ne tournait pas, on ne sait rien.
 */
export function computeAvailability(history: FleetHistory): { rows: AvailabilityRow[]; outages: GroupOutage[] } {
  const count = history.buckets.length;
  const anyData = Array.from({ length: count }, (_, i) => history.miners.some((miner) => miner.hashrate[i] != null));
  let lastMeasured = -1;
  for (let i = count - 1; i >= 0; i -= 1) {
    if (anyData[i]) { lastMeasured = i; break; }
  }

  const rows = history.miners.map((miner): AvailabilityRow => {
    const slots = miner.hashrate.map((value, i): Slot => (
      value == null ? (anyData[i] ? 'offline' : 'nodata') : value > 0 ? 'mining' : 'idle'
    ));
    const measured = slots.filter((slot) => slot !== 'nodata').length;
    const mining = slots.filter((slot) => slot === 'mining').length;
    let offlineSince: number | null = null;
    let offlineBeforeRange = false;
    if (lastMeasured >= 0 && slots[lastMeasured] === 'offline') {
      let start = lastMeasured;
      while (start > 0 && slots[start - 1] === 'offline') start -= 1;
      offlineSince = history.buckets[start];
      offlineBeforeRange = start === 0;
    }
    return { id: miner.id, name: miner.name, slots, miningRatio: measured ? mining / measured : null, offlineSince, offlineBeforeRange };
  });

  // Pannes groupees : au moins deux mineurs qui cessent de repondre dans la
  // meme tranche (ou la suivante : le releve n'est pas instantane).
  const outages: GroupOutage[] = [];
  for (let i = 1; i < count; i += 1) {
    const fell = rows.filter((row) => row.slots[i] === 'offline' && (row.slots[i - 1] === 'mining' || row.slots[i - 1] === 'idle'));
    if (!fell.length) continue;
    const previous = outages[outages.length - 1];
    if (previous && i - previous.index <= 1) {
      previous.miners.push(...fell.map((row) => ({ id: row.id, name: row.name })));
    } else {
      outages.push({ index: i, miners: fell.map((row) => ({ id: row.id, name: row.name })) });
    }
  }
  return { rows, outages: outages.filter((outage) => outage.miners.length >= 2) };
}

/**
 * Grille d'une ligne. Sur telephone : nom et resume en haut, bande sur toute
 * la largeur en dessous. Au-dela de 640 px : trois colonnes de largeur fixe,
 * les memes pour chaque ligne, sans quoi les bandes ne s'aligneraient pas.
 */
const ROW_GRID = 'grid gap-x-3 grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[9rem_minmax(0,1fr)_8.5rem]';

const SLOT_CLASS: Record<Slot, string> = {
  mining: 'bg-emerald-500/70',
  idle: 'bg-slate-400/35',
  offline: 'bg-rose-500/85',
  nodata: 'bg-white/[0.06]',
};

/**
 * Disponibilite d'un mineur dans une cellule du tableau : sa bande sur la
 * periode, d'un seul trait, et la part du temps passee a miner. Une bande
 * verte de bout en bout se lit d'un coup d'oeil, un trou rouge aussi ; la
 * courbe de hashrate qu'elle remplace restait plate a cette taille.
 */
export function AvailabilityBar({ row, name, rangeText }: {
  row: AvailabilityRow | undefined;
  name: string;
  /** Periode affichee, pour la description (« 12 h »). */
  rangeText: string;
}) {
  const t = useT();
  const [tipHandlers, tipBubble] = useTouchTips();
  if (!row || row.miningRatio == null) return <span className="text-slate-500">—</span>;
  // Tranches identiques consecutives regroupees : un trait net, sans
  // soixante-douze elements par ligne.
  const runs: Array<{ slot: Slot; length: number }> = [];
  for (const slot of row.slots) {
    const last = runs[runs.length - 1];
    if (last?.slot === slot) last.length += 1;
    else runs.push({ slot, length: 1 });
  }
  const percent = Math.round(row.miningRatio * 100);
  const label = row.offlineSince != null
    ? t(`${name} : ${percent} % du temps en minage sur ${rangeText}, hors ligne en ce moment`, `${name}: ${percent}% of the time mining over ${rangeText}, offline right now`)
    : t(`${name} : ${percent} % du temps en minage sur ${rangeText}`, `${name}: ${percent}% of the time mining over ${rangeText}`);
  return (
    <span className="inline-flex items-center gap-2" role="img" aria-label={label} title={label} {...tipHandlers}>
      <span className="flex w-24 h-2.5 overflow-hidden rounded-sm bg-white/[0.06]" aria-hidden="true">
        {runs.map((run, i) => (
          <span key={i} className={SLOT_CLASS[run.slot]} style={{ flex: `${run.length} 1 0px` }} />
        ))}
      </span>
      <span className="w-10 text-right text-slate-300" aria-hidden="true">{percent} %</span>
      {tipBubble}
    </span>
  );
}

export function AvailabilityTimeline({
  history,
  nameOf,
}: {
  history: FleetHistory;
  /** Nom affiche (noms en double rendus distincts). */
  nameOf: (id: string, fallback: string) => string;
}) {
  const t = useT();
  const { lang } = useLang();
  const [tipHandlers, tipBubble] = useTouchTips();
  const { rows, outages } = useMemo(() => computeAvailability(history), [history]);
  const count = history.buckets.length;
  const withDay = isLongRange(history.range);
  const slotLabel = (slot: Slot) => ({
    mining: t('Mine', 'Mining'),
    idle: t('En ligne, ne mine pas', 'Online, not mining'),
    offline: t('Hors ligne', 'Offline'),
    nodata: t('Pas de mesure', 'No data'),
  })[slot];

  // Quatre reperes d'heure sous les bandes.
  const ticks = count > 1 ? [0, Math.round((count - 1) / 3), Math.round((2 * (count - 1)) / 3), count - 1] : [0];

  // Lecture : le fait le plus important de la periode, en une phrase.
  const offlineNow = rows.filter((row) => row.offlineSince != null);
  const lastOutage = outages[outages.length - 1];
  // Les memes noms que les bandes (deux « Bitaxe » restent distincts).
  const namesOf = (outage: GroupOutage) => outage.miners.map((m) => nameOf(m.id, m.name));
  const reading = lastOutage
    ? t(
      `⚡ Vers ${clockLabel(history.buckets[lastOutage.index], lang, withDay)}, ${lastOutage.miners.length} mineurs ont cessé de répondre en même temps (${namesOf(lastOutage).join(', ')}) : une seule cause est probable, le courant, une multiprise ou le Wi-Fi.`,
      `⚡ Around ${clockLabel(history.buckets[lastOutage.index], lang, withDay)}, ${lastOutage.miners.length} miners stopped responding at once (${namesOf(lastOutage).join(', ')}): one cause is likely, power, a power strip or the Wi-Fi.`)
    : offlineNow.length
      ? t(`${offlineNow.length} mineur${offlineNow.length > 1 ? 's' : ''} hors ligne en ce moment.`, `${offlineNow.length} miner${offlineNow.length > 1 ? 's' : ''} offline right now.`)
      : rows.every((row) => !row.slots.includes('offline'))
        ? t('Toute la flotte a répondu sur toute la période.', 'The whole fleet answered over the whole period.')
        : t('Des interruptions sur la période, toutes terminées.', 'Some interruptions over the period, all over now.');

  return (
    <div {...tipHandlers}>
      {tipBubble}
      <p className={`mb-3 text-[13px] leading-relaxed ${lastOutage || offlineNow.length ? 'text-slate-200' : 'text-slate-400'}`}>{reading}</p>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 mb-3 text-[12px] text-slate-400">
        {(['mining', 'idle', 'offline', 'nodata'] as const).map((slot) => (
          <span key={slot} className="inline-flex items-center gap-1.5">
            <span className={`w-3 h-3 rounded-sm ${SLOT_CLASS[slot]} ${slot === 'nodata' ? 'border border-white/10' : ''}`} aria-hidden="true" />
            {slotLabel(slot)}
          </span>
        ))}
      </div>

      {/* Sous 640 px : nom et resume sur une ligne, la bande en dessous sur
          toute la largeur. Au-dela, trois colonnes de largeur fixe, pour que
          les bandes de toutes les lignes restent alignees. */}
      <div className="grid gap-y-1.5">
        {/* Reperes des pannes groupees, au-dessus des bandes. */}
        {outages.length > 0 && (
          <div className={ROW_GRID}>
            <div className="relative h-5 col-span-2 sm:col-span-1 sm:col-start-2" aria-hidden="true">
              {outages.map((outage) => (
                <span
                  key={outage.index}
                  className="absolute -translate-x-1/2 bottom-0 text-[11px] font-semibold text-rose-400 whitespace-nowrap"
                  style={{ left: `${((outage.index + 0.5) / count) * 100}%` }}
                  title={`${clockLabel(history.buckets[outage.index], lang, withDay)} · ${namesOf(outage).join(', ')}`}
                >
                  ⚡{outage.miners.length}
                </span>
              ))}
            </div>
          </div>
        )}

        {rows.map((row) => {
          const name = nameOf(row.id, row.name);
          const state = row.offlineSince != null
            ? row.offlineBeforeRange
              ? t('Hors ligne depuis le début de la période', 'Offline since the start of the period')
              : t(`Hors ligne depuis ${clockLabel(row.offlineSince, lang, withDay)}`, `Offline since ${clockLabel(row.offlineSince, lang, withDay)}`)
            : row.miningRatio != null
              ? t(`${Math.round(row.miningRatio * 100)} % du temps en minage`, `${Math.round(row.miningRatio * 100)}% of the time mining`)
              : t('Pas de mesure', 'No data');
          return (
            <div key={row.id} className={`${ROW_GRID} items-center gap-y-1`}>
              <div className="col-start-1 row-start-1 truncate text-[12.5px] text-slate-300" title={name}>{name}</div>
              <div
                className="col-start-1 col-span-2 row-start-2 sm:col-start-2 sm:col-span-1 sm:row-start-1 flex h-3.5 gap-px"
                role="img"
                aria-label={`${name} : ${state}`}
              >
                {row.slots.map((slot, i) => (
                  <span
                    key={i}
                    className={`flex-1 min-w-0 rounded-[1px] data-tip:relative data-tip:outline data-tip:outline-2 data-tip:outline-slate-100 ${SLOT_CLASS[slot]}`}
                    title={`${name} · ${bucketLabel(history, i, lang)} · ${slotLabel(slot)}`}
                  />
                ))}
              </div>
              <div className={`col-start-2 row-start-1 sm:col-start-3 text-right text-[12px] ${row.offlineSince != null ? 'text-rose-400' : 'text-slate-400'}`}>
                {row.offlineSince != null
                  ? (row.offlineBeforeRange
                    ? t('Hors ligne', 'Offline')
                    : t(`Hors ligne depuis ${clockLabel(row.offlineSince, lang, withDay)}`, `Offline since ${clockLabel(row.offlineSince, lang, withDay)}`))
                  : row.miningRatio != null ? `${Math.round(row.miningRatio * 100)} %` : '—'}
              </div>
            </div>
          );
        })}

        <div className={ROW_GRID}>
          <div className="relative h-4 mt-1 col-span-2 sm:col-span-1 sm:col-start-2 text-[11px] text-slate-500" aria-hidden="true">
            {ticks.map((index, k) => (
              <span
                key={index}
                className={`absolute top-0 whitespace-nowrap ${k === 0 ? '' : k === ticks.length - 1 ? '-translate-x-full' : '-translate-x-1/2'}`}
                style={{ left: k === 0 ? 0 : k === ticks.length - 1 ? '100%' : `${((index + 0.5) / count) * 100}%` }}
              >
                {clockLabel(k === ticks.length - 1 ? history.buckets[index] + history.bucketMs : history.buckets[index], lang, withDay)}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
