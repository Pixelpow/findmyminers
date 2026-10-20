/**
 * Cout reel de l'electricite consommee par la flotte.
 *
 * « Puissance actuelle × 24 h × prix moyen » ignore les heures creuses, les
 * couleurs Tempo et les arrets. Ici, la consommation mesuree (telemetrie) est
 * integree dans le temps, et chaque kWh est compte au prix en vigueur a cet
 * instant : heures pleines ou creuses, couleur du jour Tempo, remise
 * fournisseur comprise.
 */
import { effectiveEurKwh, findTariff } from '@/lib/energy-tariffs';
import { readPowerSamples } from '@/server/app-store-db';
import { readDashboardConfig, type DashboardConfig } from '@/server/miner-config';
import { isoDate, tempoColourOn, tempoDateOf, type TempoColour } from '@/server/tempo';

export type EnergyTotals = {
  kwh: number;
  eur: number;
  /** kWh comptes au prix moyen, faute de connaitre la couleur Tempo du jour. */
  estimatedKwh: number;
};

export type EnergyReport = {
  tariff: {
    id: string;
    offer: string;
    offerEn: string;
    discountPct: number;
    /** Heures creuses supposees de 22 h a 6 h (elles varient selon le contrat). */
    offPeakAssumed: boolean;
    /**
     * Tarif « Tempo, arret les jours rouges » sans la veille des jours rouges :
     * le prix moyen affiche suppose un arret qui ne se fera pas.
     */
    redDayIdleMissing: boolean;
  };
  /** Depuis minuit (heure locale du serveur). */
  today: EnergyTotals & { from: number };
  /** Depuis le 1er du mois. */
  month: EnergyTotals & { from: number };
  miners: Record<string, { today: EnergyTotals; month: EnergyTotals }>;
  computedAt: number;
};

type PriceSettings = { tariffId?: string; discountPct: number; customEurKwh: number };
type Price = { eurKwh: number; estimated: boolean };

/**
 * Ecart maximal entre deux mesures pour relier leurs consommations : au-dela,
 * le mineur ne repondait plus (ou l'application etait arretee) et l'energie de
 * l'intervalle est inconnue. Apres 48 h la telemetrie ne garde qu'un point
 * toutes les 5 minutes : la limite doit rester au-dessus.
 */
const MAX_GAP_MS = 11 * 60_000;
const TEMPO_TARIFFS = new Set(['edf-tempo', 'edf-tempo-pause-rouge']);
/** Indices des postes heures pleines / heures creuses de la grille Tempo, par couleur. */
const TEMPO_RATES: Record<Exclude<TempoColour, 'inconnu'>, [number, number]> = {
  bleu: [0, 1],
  blanc: [2, 3],
  rouge: [4, 5],
};

/** Heures creuses du tarif reglemente et de Tempo : de 22 h a 6 h. */
function isOffPeak(ts: number): boolean {
  const hour = new Date(ts).getHours();
  return hour >= 22 || hour < 6;
}

function priceSettings(config: DashboardConfig): PriceSettings {
  return {
    tariffId: config.profitability.tariffId,
    discountPct: Number(config.profitability.tariffDiscountPct) || 0,
    customEurKwh: Number(config.profitability.elecCostEurKwh) || 0,
  };
}

function makePricer(settings: PriceSettings, colours: Map<string, TempoColour>): (ts: number) => Price {
  const tariff = findTariff(settings.tariffId);
  // Autre fournisseur : le prix saisi, tel quel.
  if (!tariff || !tariff.rates.length) {
    return () => ({ eurKwh: settings.customEurKwh, estimated: false });
  }
  const factor = 1 - settings.discountPct / 100;
  const average = effectiveEurKwh(tariff, settings.discountPct) ?? settings.customEurKwh;
  if (TEMPO_TARIFFS.has(tariff.id)) {
    // « Arret les jours rouges » n'a pas de prix rouge : un mineur qui tourne
    // quand meme ce jour-la le paie au prix rouge de Tempo.
    const grid = findTariff('edf-tempo') ?? tariff;
    return (ts) => {
      const colour = colours.get(tempoDateOf(ts));
      if (!colour || colour === 'inconnu') return { eurKwh: average, estimated: true };
      const [peak, offPeak] = TEMPO_RATES[colour];
      const rate = grid.rates[isOffPeak(ts) ? offPeak : peak];
      return rate ? { eurKwh: rate.eurKwh * factor, estimated: false } : { eurKwh: average, estimated: true };
    };
  }
  if (tariff.id === 'edf-hphc' && tariff.rates.length >= 2) {
    return (ts) => ({ eurKwh: tariff.rates[isOffPeak(ts) ? 1 : 0].eurKwh * factor, estimated: false });
  }
  if (tariff.rates.length === 1) {
    const flat = tariff.rates[0].eurKwh * factor;
    return () => ({ eurKwh: flat, estimated: false });
  }
  return () => ({ eurKwh: average, estimated: true });
}

const emptyTotals = (): EnergyTotals => ({ kwh: 0, eur: 0, estimatedKwh: 0 });

function addTotals(into: EnergyTotals, add: EnergyTotals) {
  into.kwh += add.kwh;
  into.eur += add.eur;
  into.estimatedKwh += add.estimatedKwh;
}

/** Energie de [from, to[ par la methode des trapezes, chaque tranche au prix de son milieu. */
function integrate(samples: Array<[number, number]>, from: number, to: number, price: (ts: number) => Price): EnergyTotals {
  const totals = emptyTotals();
  for (let i = 1; i < samples.length; i += 1) {
    const [t0, w0] = samples[i - 1];
    const [t1, w1] = samples[i];
    const dt = t1 - t0;
    if (dt <= 0 || dt > MAX_GAP_MS) continue;
    const mid = t0 + dt / 2;
    if (mid < from || mid >= to) continue;
    const kwh = (((Math.max(0, w0) + Math.max(0, w1)) / 2) * (dt / 3_600_000)) / 1000;
    if (!(kwh > 0)) continue;
    const p = price(mid);
    totals.kwh += kwh;
    totals.eur += kwh * p.eurKwh;
    if (p.estimated) totals.estimatedKwh += kwh;
  }
  return totals;
}

/** Minuit local du jour de `ts`, et celui du lendemain (changements d'heure compris). */
function dayBounds(ts: number): [number, number] {
  const date = new Date(ts);
  return [
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(),
    new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime(),
  ];
}

function monthStartOf(ts: number): number {
  const date = new Date(ts);
  return new Date(date.getFullYear(), date.getMonth(), 1).getTime();
}

/** Couleurs des journees Tempo touchees par [from, to[ ; la premiere a commence la veille a 6 h. */
async function coloursFor(settings: PriceSettings, from: number, to: number): Promise<Map<string, TempoColour>> {
  const colours = new Map<string, TempoColour>();
  if (!TEMPO_TARIFFS.has(settings.tariffId ?? '')) return colours;
  const dates: string[] = [];
  const cursor = new Date(from);
  if (cursor.getHours() < 6) cursor.setDate(cursor.getDate() - 1);
  const last = tempoDateOf(Math.max(from, to - 1));
  for (let guard = 0; guard < 40; guard += 1) {
    const date = isoDate(cursor);
    dates.push(date);
    if (date >= last) break;
    cursor.setDate(cursor.getDate() + 1);
  }
  const found = await Promise.all(dates.map((date) => tempoColourOn(date)));
  dates.forEach((date, i) => colours.set(date, found[i]));
  return colours;
}

/** Jours deja ecoules, calcules une fois : leurs mesures ne bougent plus. */
const pastDays = new Map<string, EnergyTotals>();
const PAST_DAYS_MAX = 20_000;

async function buildReport(orgId: string, config: DashboardConfig, settings: PriceSettings, signature: string): Promise<EnergyReport> {
  const now = Date.now();
  const [todayStart] = dayBounds(now);
  const monthStart = monthStartOf(now);
  const isTempo = TEMPO_TARIFFS.has(settings.tariffId ?? '');
  const price = makePricer(settings, await coloursFor(settings, monthStart, now));

  if (pastDays.size > PAST_DAYS_MAX) pastDays.clear();

  const today = emptyTotals();
  const month = emptyTotals();
  const miners: EnergyReport['miners'] = {};
  for (const miner of config.miners) {
    const minerToday = integrate(readPowerSamples(orgId, miner.id, todayStart - MAX_GAP_MS, now), todayStart, now, price);
    const minerMonth = emptyTotals();
    for (let dayStart = monthStart; dayStart < todayStart;) {
      const [, dayEnd] = dayBounds(dayStart);
      const key = `${orgId}|${miner.id}|${signature}|${dayStart}`;
      let day = pastDays.get(key);
      if (!day) {
        day = integrate(readPowerSamples(orgId, miner.id, dayStart - MAX_GAP_MS, dayEnd), dayStart, dayEnd, price);
        // Une couleur Tempo encore inconnue le sera peut-etre au prochain calcul.
        if (!isTempo || day.estimatedKwh === 0) pastDays.set(key, day);
      }
      addTotals(minerMonth, day);
      dayStart = dayEnd;
    }
    addTotals(minerMonth, minerToday);
    miners[miner.id] = { today: minerToday, month: minerMonth };
    addTotals(today, minerToday);
    addTotals(month, minerMonth);
  }

  const tariff = findTariff(settings.tariffId);
  const listed = Boolean(tariff && tariff.rates.length);
  return {
    tariff: {
      id: tariff?.id ?? 'custom',
      offer: listed && tariff ? `${tariff.provider} ${tariff.offer}` : 'Prix saisi',
      offerEn: listed && tariff ? `${tariff.provider} ${tariff.offerEn}` : 'Entered price',
      discountPct: listed ? settings.discountPct : 0,
      offPeakAssumed: tariff?.id === 'edf-hphc',
      redDayIdleMissing: redDayIdleMissing(config),
    },
    today: { ...today, from: todayStart },
    month: { ...month, from: monthStart },
    miners,
    computedAt: now,
  };
}

/**
 * Le tarif « Tempo, arret les jours rouges » compte sur la veille des jours
 * rouges (Automatisation). Sans elle, la flotte mine au prix rouge, jusqu'a
 * 0,73 €/kWh en heures pleines, de novembre a mars.
 */
export function redDayIdleMissing(config: DashboardConfig): boolean {
  if (config.profitability.tariffId !== 'edf-tempo-pause-rouge') return false;
  const tempo = config.minerPower?.tempo;
  return !(tempo?.enabled && (!tempo.colours?.length || tempo.colours.includes('rouge')));
}

/**
 * Energie et cout de toute la flotte sur [from, to[ (bilan mensuel) : meme
 * calcul que le rapport du mois en cours, jour par jour, tarif et couleurs
 * Tempo compris. Les points bruts sont gardes 31 jours.
 */
export async function getEnergyBetween(orgId: string, from: number, to: number): Promise<EnergyTotals> {
  const config = await readDashboardConfig(orgId);
  const settings = priceSettings(config);
  const price = makePricer(settings, await coloursFor(settings, from, to));
  const total = emptyTotals();
  for (const miner of config.miners) {
    for (let dayStart = from; dayStart < to;) {
      const dayEnd = Math.min(dayBounds(dayStart)[1], to);
      addTotals(total, integrate(readPowerSamples(orgId, miner.id, dayStart - MAX_GAP_MS, dayEnd), dayStart, dayEnd, price));
      dayStart = dayEnd;
    }
  }
  return total;
}

const REPORT_TTL_MS = 60_000;
const reports = new Map<string, { at: number; report: EnergyReport }>();
const reportsInFlight = new Map<string, Promise<EnergyReport>>();

/**
 * Cout de l'electricite aujourd'hui et ce mois-ci, flotte et mineur par
 * mineur. Recalcule au plus une fois par minute, et tout de suite apres un
 * changement de tarif.
 */
export async function getEnergyReport(orgId: string): Promise<EnergyReport> {
  const config = await readDashboardConfig(orgId);
  const settings = priceSettings(config);
  const signature = `${settings.tariffId ?? ''}|${settings.discountPct}|${settings.customEurKwh}`;
  // La veille Tempo activee doit faire disparaitre l'avertissement tout de suite.
  const key = `${orgId}|${signature}|${redDayIdleMissing(config) ? 'red-missing' : 'ok'}`;
  const cached = reports.get(key);
  if (cached && Date.now() - cached.at < REPORT_TTL_MS) return cached.report;
  let pending = reportsInFlight.get(key);
  if (!pending) {
    pending = buildReport(orgId, config, settings, signature)
      .then((report) => {
        reports.set(key, { at: Date.now(), report });
        return report;
      })
      .finally(() => reportsInFlight.delete(key));
    reportsInFlight.set(key, pending);
  }
  return pending;
}

/** Rapport fictif pour DEMO_MODE, tire de la flotte de demonstration au prix Base. */
export function buildDemoEnergyReport(
  fleet: Array<{ id: string; online: boolean; latest?: { powerW?: number } | null }>,
): EnergyReport {
  const now = Date.now();
  const [todayStart] = dayBounds(now);
  const monthStart = monthStartOf(now);
  const eurKwh = findTariff('edf-base')?.rates[0]?.eurKwh ?? 0.2;
  const hoursToday = (now - todayStart) / 3_600_000;
  const hoursMonth = (now - monthStart) / 3_600_000;
  const today = emptyTotals();
  const month = emptyTotals();
  const miners: EnergyReport['miners'] = {};
  for (const miner of fleet) {
    const kw = (miner.latest?.powerW || 0) / 1000;
    // Le mineur en panne de la demo s'est arrete en milieu de journee.
    const kwhToday = kw * hoursToday * (miner.online ? 1 : 0.5);
    const kwhMonth = kw * hoursMonth * (miner.online ? 0.98 : 0.9);
    const minerToday = { kwh: kwhToday, eur: kwhToday * eurKwh, estimatedKwh: 0 };
    const minerMonth = { kwh: kwhMonth, eur: kwhMonth * eurKwh, estimatedKwh: 0 };
    miners[miner.id] = { today: minerToday, month: minerMonth };
    addTotals(today, minerToday);
    addTotals(month, minerMonth);
  }
  return {
    tariff: { id: 'edf-base', offer: 'EDF Tarif Bleu — option Base', offerEn: 'EDF Tarif Bleu — Base option', discountPct: 0, offPeakAssumed: false, redDayIdleMissing: false },
    today: { ...today, from: todayStart },
    month: { ...month, from: monthStart },
    miners,
    computedAt: now,
  };
}
