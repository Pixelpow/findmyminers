/**
 * Tarifs de l'électricité en France — grille du tarif réglementé de vente (TRV)
 * en vigueur depuis le 1er août 2026, prix TTC pour un compteur 6 kVA.
 *
 * Le TRV est révisé deux fois par an (février et août). À la prochaine révision,
 * seules les valeurs `eurKwh` de ce fichier sont à mettre à jour.
 *
 * Pourquoi une moyenne pondérée : un mineur tourne 24 h/24. Comparer des tarifs
 * sur leur seul prix « heures pleines » n'a aucun sens pour cet usage — ce qui
 * compte est le prix moyen réellement payé sur une année complète de
 * fonctionnement, heures creuses et couleurs Tempo comprises.
 */

export const TARIFF_GRID_DATE = '2026-08-01';

/** Répartition horaire standard du TRV : 8 h creuses, 16 h pleines. */
const HP_HOURS_PER_DAY = 16;
const HC_HOURS_PER_DAY = 8;

/** Saison Tempo : 300 jours bleus, 43 blancs, 22 rouges (du 1er novembre au 31 mars). */
const TEMPO_BLUE_DAYS = 300;
const TEMPO_WHITE_DAYS = 43;
const TEMPO_RED_DAYS = 22;

export type TariffRate = {
  label: string;
  labelEn: string;
  /** Prix TTC du kWh. */
  eurKwh: number;
  /** Heures passées dans ce poste tarifaire sur une année de fonctionnement. */
  hoursPerYear: number;
};

export type Tariff = {
  id: string;
  provider: string;
  offer: string;
  offerEn: string;
  rates: TariffRate[];
  note: string;
  noteEn: string;
};

export const TARIFFS: Tariff[] = [
  {
    id: 'edf-base',
    provider: 'EDF',
    offer: 'Tarif Bleu — option Base',
    offerEn: 'Tarif Bleu — Base option',
    rates: [
      { label: 'Prix unique', labelEn: 'Single rate', eurKwh: 0.2001, hoursPerYear: 365 * 24 },
    ],
    note: 'Un seul prix, à toute heure. La référence à laquelle se comparent les offres de marché.',
    noteEn: 'One rate, around the clock. The benchmark other offers are compared against.',
  },
  {
    id: 'edf-hphc',
    provider: 'EDF',
    offer: 'Tarif Bleu — Heures Pleines / Creuses',
    offerEn: 'Tarif Bleu — Peak / Off-peak',
    rates: [
      { label: 'Heures pleines', labelEn: 'Peak hours', eurKwh: 0.2142, hoursPerYear: HP_HOURS_PER_DAY * 365 },
      { label: 'Heures creuses', labelEn: 'Off-peak hours', eurKwh: 0.1589, hoursPerYear: HC_HOURS_PER_DAY * 365 },
    ],
    note: 'Intéressant seulement si une partie notable de la conso tombe en heures creuses — ce qui est le cas d’un mineur qui tourne en continu.',
    noteEn: 'Worth it only when a real share of consumption lands off-peak — which is the case for a miner running non-stop.',
  },
  {
    id: 'edf-tempo',
    provider: 'EDF',
    offer: 'Tempo — mineur en continu',
    offerEn: 'Tempo — miner running non-stop',
    rates: [
      { label: 'Jours bleus, HP', labelEn: 'Blue days, peak', eurKwh: 0.1654, hoursPerYear: HP_HOURS_PER_DAY * TEMPO_BLUE_DAYS },
      { label: 'Jours bleus, HC', labelEn: 'Blue days, off-peak', eurKwh: 0.1356, hoursPerYear: HC_HOURS_PER_DAY * TEMPO_BLUE_DAYS },
      { label: 'Jours blancs, HP', labelEn: 'White days, peak', eurKwh: 0.1921, hoursPerYear: HP_HOURS_PER_DAY * TEMPO_WHITE_DAYS },
      { label: 'Jours blancs, HC', labelEn: 'White days, off-peak', eurKwh: 0.1536, hoursPerYear: HC_HOURS_PER_DAY * TEMPO_WHITE_DAYS },
      { label: 'Jours rouges, HP', labelEn: 'Red days, peak', eurKwh: 0.7295, hoursPerYear: HP_HOURS_PER_DAY * TEMPO_RED_DAYS },
      { label: 'Jours rouges, HC', labelEn: 'Red days, off-peak', eurKwh: 0.1615, hoursPerYear: HC_HOURS_PER_DAY * TEMPO_RED_DAYS },
    ],
    note: 'Les 22 jours rouges coûtent 3,6 fois le prix Base en heures pleines. Même en les subissant, la moyenne annuelle reste sous le tarif Base.',
    noteEn: 'The 22 red days cost 3.6× the Base rate during peak hours. Even taking them head-on, the yearly average stays below the Base tariff.',
  },
  {
    id: 'edf-tempo-pause-rouge',
    provider: 'EDF',
    offer: 'Tempo — arrêt les jours rouges',
    offerEn: 'Tempo — paused on red days',
    rates: [
      { label: 'Jours bleus, HP', labelEn: 'Blue days, peak', eurKwh: 0.1654, hoursPerYear: HP_HOURS_PER_DAY * TEMPO_BLUE_DAYS },
      { label: 'Jours bleus, HC', labelEn: 'Blue days, off-peak', eurKwh: 0.1356, hoursPerYear: HC_HOURS_PER_DAY * TEMPO_BLUE_DAYS },
      { label: 'Jours blancs, HP', labelEn: 'White days, peak', eurKwh: 0.1921, hoursPerYear: HP_HOURS_PER_DAY * TEMPO_WHITE_DAYS },
      { label: 'Jours blancs, HC', labelEn: 'White days, off-peak', eurKwh: 0.1536, hoursPerYear: HC_HOURS_PER_DAY * TEMPO_WHITE_DAYS },
    ],
    note: 'Le tarif le plus bas, au prix de 22 jours d’arrêt par an — soit environ 6 % du hashrate annuel sacrifié.',
    noteEn: 'The cheapest rate, at the cost of 22 idle days a year — roughly 6% of yearly hashrate given up.',
  },
  {
    id: 'custom',
    provider: '—',
    offer: 'Autre fournisseur (saisie manuelle)',
    offerEn: 'Other supplier (manual entry)',
    rates: [],
    note: 'Saisis directement ton prix moyen au kWh, tel qu’il figure sur ta facture.',
    noteEn: 'Enter your average price per kWh, as it appears on your bill.',
  },
];

/**
 * Prix moyen du kWh réellement payé sur une année de fonctionnement, remise
 * fournisseur appliquée. Beaucoup d'offres de marché se positionnent comme
 * « TRV moins X % » : la remise permet de les reproduire sans nouvelle grille.
 */
export function effectiveEurKwh(tariff: Tariff, discountPct = 0): number | null {
  const totalHours = tariff.rates.reduce((sum, r) => sum + r.hoursPerYear, 0);
  if (totalHours <= 0) return null;
  const totalCost = tariff.rates.reduce((sum, r) => sum + r.eurKwh * r.hoursPerYear, 0);
  return (totalCost / totalHours) * (1 - discountPct / 100);
}

/** Heures de fonctionnement par an supposées par le tarif (8 760 h, sauf arrêt programmé). */
export function runningHoursPerYear(tariff: Tariff): number {
  return tariff.rates.reduce((sum, r) => sum + r.hoursPerYear, 0);
}

export function findTariff(id: string | undefined): Tariff | undefined {
  return TARIFFS.find((tariff) => tariff.id === id);
}
