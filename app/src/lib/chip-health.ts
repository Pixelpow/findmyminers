/**
 * Le detail par puce que publient les firmwares, et ce qu'on en conclut.
 * Partage par les alertes du serveur et la fiche mineur : les deux disent la
 * meme chose, aux memes seuils.
 *
 * Ce qui existe sur le terrain (octobre 2026) :
 *   - AxeOS officiel (v2.12+) et ses derives : `hashrateMonitor`, hashrate de
 *     chaque puce et de ses domaines en GH/s, mesure par la puce elle-meme,
 *     plus un compteur d'erreurs par puce depuis son demarrage ; et
 *     `errorPercentage`, erreurs / hashrate sur le dernier intervalle.
 *   - Firmware NerdQAxe : `asicTemps`, une temperature par puce… a zero tant
 *     que le firmware ne la remplit pas.
 *   - ThorOS : compteurs d'erreurs detailles, aucune mesure par puce.
 */

/** Une puce : ce que le firmware en publie, tout est facultatif. */
export type ChipReading = {
  /** Hashrate mesure par la puce, en GH/s. */
  hashrateGHs?: number;
  /** Hashrate de chacun de ses domaines, en GH/s. */
  domainsGHs?: number[];
  /** Erreurs comptees par la puce depuis son demarrage. */
  errorCount?: number;
  /** Temperature de la puce, quand le firmware la renseigne. */
  tempC?: number;
};

export type ChipReport = {
  chips: ChipReading[];
  /** Hashrate attendu par puce a la frequence actuelle, en GH/s. */
  expectedPerChipGHs?: number;
  /** Taux d'erreurs du mineur, en % (calcul du firmware). */
  errorRatePct?: number;
  /** Raisons des parts rejetees depuis le demarrage. */
  rejectReasons?: Array<{ message: string; count: number }>;
  /** Compteurs d'erreurs detailles (ThorOS), depuis le demarrage. */
  errorCounters?: Record<string, number>;
};

/** Au-dela, le reglage est a la limite ; au-dela du second, trop pousse. */
export const ERROR_RATE_WARN_PCT = 5;
export const ERROR_RATE_ALERT_PCT = 10;
/** Une puce sous 60 % de ce qu'elle devrait produire. */
export const WEAK_CHIP_RATIO = 0.6;
/** Un domaine sous la moitie de ses voisins. */
export const WEAK_DOMAIN_RATIO = 0.5;
/** Une puce 10 °C au-dessus de ses voisines. */
export const HOT_CHIP_SPREAD_C = 10;

export type ChipVerdict = {
  /** 0 pour la premiere puce. */
  index: number;
  hashrateGHs?: number;
  /** Hashrate rapporte a ce qu'elle devrait produire (ou a ses voisines). */
  ratio?: number;
  domains: Array<{ ghs: number; ratio: number }>;
  /** Part des erreurs du mineur qui viennent de cette puce (0 a 1). */
  errorShare?: number;
  /** Taux d'erreurs estime de la puce, en %. */
  errorRatePct?: number;
  tempC?: number;
  weak: boolean;
  weakDomains: number[];
  hot: boolean;
};

export type ChipAnalysis = {
  chips: ChipVerdict[];
  errorRatePct?: number;
  errorLevel: 'ok' | 'warn' | 'high' | 'unknown';
  /** Puce qui fait l'essentiel des erreurs (60 % ou plus), s'il y en a une. */
  worstErrorChip?: number;
};

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function errorLevelOf(pct: number | undefined): ChipAnalysis['errorLevel'] {
  if (pct === undefined || !Number.isFinite(pct)) return 'unknown';
  if (pct >= ERROR_RATE_ALERT_PCT) return 'high';
  if (pct >= ERROR_RATE_WARN_PCT) return 'warn';
  return 'ok';
}

/** Ce que disent les puces : faibles, chaudes, et qui fait les erreurs. */
export function analyseChips(report: ChipReport | null | undefined, thermalThresholdC = Infinity): ChipAnalysis | null {
  if (!report) return null;
  const chips = report.chips;
  const hashrates = chips.map((chip) => chip.hashrateGHs).filter((value): value is number => typeof value === 'number');
  const chipMedian = median(hashrates);
  const temps = chips.map((chip) => chip.tempC).filter((value): value is number => typeof value === 'number');

  // Part des erreurs : les compteurs courent depuis le meme demarrage, leur
  // proportion dit quelle puce se trompe. Ramenee au hashrate de chaque puce,
  // elle donne son propre taux.
  const counts = chips.map((chip) => chip.errorCount);
  const totalErrors = counts.every((count) => typeof count === 'number') ? counts.reduce<number>((sum, count) => sum + (count ?? 0), 0) : 0;
  const totalHash = hashrates.length === chips.length ? hashrates.reduce((sum, value) => sum + value, 0) : 0;

  const verdicts = chips.map((chip, index): ChipVerdict => {
    const reference = report.expectedPerChipGHs && report.expectedPerChipGHs > 0
      ? report.expectedPerChipGHs
      : chips.length > 1 ? chipMedian : 0;
    const ratio = chip.hashrateGHs !== undefined && reference > 0 ? chip.hashrateGHs / reference : undefined;
    const domainMedian = median(chip.domainsGHs ?? []);
    const domains = (chip.domainsGHs ?? []).map((ghs) => ({ ghs, ratio: domainMedian > 0 ? ghs / domainMedian : 1 }));
    const weakDomains = domains.flatMap((domain, i) => (domain.ratio < WEAK_DOMAIN_RATIO ? [i] : []));
    const errorShare = totalErrors > 0 ? (chip.errorCount ?? 0) / totalErrors : undefined;
    const errorRatePct = errorShare !== undefined && report.errorRatePct !== undefined && totalHash > 0 && chip.hashrateGHs
      ? report.errorRatePct * errorShare * (totalHash / chip.hashrateGHs)
      : chips.length === 1 ? report.errorRatePct : undefined;
    const others = temps.length > 1 && chip.tempC !== undefined ? median(temps.filter((_, i) => i !== index)) : undefined;
    const hot = chip.tempC !== undefined
      && (chip.tempC >= thermalThresholdC || (others !== undefined && chip.tempC - others >= HOT_CHIP_SPREAD_C));
    return {
      index,
      hashrateGHs: chip.hashrateGHs,
      ratio,
      domains,
      errorShare,
      errorRatePct,
      tempC: chip.tempC,
      weak: ratio !== undefined && ratio < WEAK_CHIP_RATIO,
      weakDomains,
      hot,
    };
  });

  const worst = verdicts.length > 1
    ? verdicts.reduce<ChipVerdict | undefined>((best, chip) => ((chip.errorShare ?? 0) > (best?.errorShare ?? 0) ? chip : best), undefined)
    : undefined;
  return {
    chips: verdicts,
    errorRatePct: report.errorRatePct,
    errorLevel: errorLevelOf(report.errorRatePct),
    worstErrorChip: worst && (worst.errorShare ?? 0) >= 0.6 ? worst.index : undefined,
  };
}
