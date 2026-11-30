/**
 * Ce que chaque reglage a reellement donne sur un mineur.
 *
 * L'application enregistre, a chaque mesure, la frequence et la tension en
 * vigueur avec le hashrate, la consommation et la temperature. En regroupant
 * ces mesures par reglage, on sait lequel depense le moins d'electricite par
 * hash sur CETTE machine, dans SA piece : une mesure, pas une estimation.
 */

export type TuningSample = {
  ts: number;
  hashrateTHs: number;
  powerW: number;
  tempAvg: number;
  frequencyMHz?: number;
  coreVoltageMV?: number;
};

export type TuningRow = {
  frequencyMHz: number;
  coreVoltageMV: number;
  /** Temps passe a miner avec ce reglage. */
  hours: number;
  hashrateTHs: number;
  powerW: number;
  /** Joules par terahash : plus bas, plus efficace. */
  jPerTh: number;
  tempAvg: number;
  /** Le reglage de la derniere mesure. */
  current: boolean;
  /** Le plus efficace de ceux qui ont tourne assez longtemps. */
  best: boolean;
};

/**
 * Une mesure toutes les 20 s pendant 48 h, puis une par tranche de 5 minutes
 * (l'historique est allege au-dela). Un ecart plus long est un trou
 * (application arretee, mineur muet) : la mesure qui le suit ne compte que
 * pour elle-meme.
 */
const MAX_GAP_MS = 330_000;
const DEFAULT_GAP_MS = 20_000;

/**
 * Regroupe les mesures par reglage. Seules comptent celles ou le mineur
 * minait vraiment (hashrate et consommation non nuls) : une veille ou un
 * redemarrage ne disent rien d'un reglage. Un reglage vu moins de `minHours`
 * est ecarte, son resultat tient du hasard.
 */
export function summariseTunings(points: TuningSample[], minHours = 1): TuningRow[] {
  type Bucket = { frequencyMHz: number; coreVoltageMV: number; ms: number; hash: number; power: number; temp: number };
  const buckets = new Map<string, Bucket>();
  let previousTs = 0;
  let lastKey = '';

  for (const point of [...points].sort((a, b) => a.ts - b.ts)) {
    const elapsed = previousTs ? point.ts - previousTs : DEFAULT_GAP_MS;
    const gap = elapsed > MAX_GAP_MS ? DEFAULT_GAP_MS : elapsed;
    previousTs = point.ts;
    const frequencyMHz = Math.round(point.frequencyMHz ?? 0);
    const coreVoltageMV = Math.round(point.coreVoltageMV ?? 0);
    if (!frequencyMHz || !coreVoltageMV) continue;
    const key = `${frequencyMHz}/${coreVoltageMV}`;
    lastKey = key;
    if (!(point.hashrateTHs > 0) || !(point.powerW > 0) || gap <= 0) continue;
    const bucket = buckets.get(key) ?? { frequencyMHz, coreVoltageMV, ms: 0, hash: 0, power: 0, temp: 0 };
    // Moyennes ponderees par la duree : une mesure isolee apres un trou pese moins.
    bucket.ms += gap;
    bucket.hash += point.hashrateTHs * gap;
    bucket.power += point.powerW * gap;
    bucket.temp += point.tempAvg * gap;
    buckets.set(key, bucket);
  }

  const rows = [...buckets.entries()]
    .map(([key, bucket]): TuningRow => {
      const hashrateTHs = bucket.hash / bucket.ms;
      const powerW = bucket.power / bucket.ms;
      return {
        frequencyMHz: bucket.frequencyMHz,
        coreVoltageMV: bucket.coreVoltageMV,
        hours: bucket.ms / 3_600_000,
        hashrateTHs,
        powerW,
        jPerTh: powerW / hashrateTHs,
        tempAvg: bucket.temp / bucket.ms,
        current: key === lastKey,
        best: false,
      };
    })
    .filter((row) => row.hours >= minHours && Number.isFinite(row.jPerTh))
    .sort((a, b) => a.jPerTh - b.jPerTh);

  // « Le plus efficace » n'a de sens qu'entre plusieurs reglages.
  if (rows.length > 1) rows[0].best = true;
  return rows;
}
