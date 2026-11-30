/**
 * Bilan du mois ecoule, envoye le 1er a l'heure du rapport quotidien
 * (voir alerts.ts) : energie et cout, hashrate moyen, temps mesure, records
 * et chance d'avoir trouve un bloc, par monnaie.
 *
 * Les moyennes viennent du resume horaire (garde sans limite), l'energie des
 * points bruts (31 jours, de quoi couvrir le mois juste ecoule).
 */
import { readDashboardConfig } from '@/server/miner-config';
import { readTelemetryHourly } from '@/server/telemetry-store';
import { getEnergyBetween } from '@/server/energy-cost';
import { readHallOfFame } from '@/server/miner-diff-db';
import { getBchDifficulty, getCryptoData } from '@/server/profitability';
import { coinOfPool, type Coin } from '@/lib/coins';

type Translate = (fr: string, en: string) => string;

const HOUR_MS = 60 * 60 * 1000;

const fmtDiff = (value: number) => {
  const units: Array<[number, string]> = [[1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k']];
  const unit = units.find(([size]) => value >= size);
  return unit ? `${(value / unit[0]).toFixed(1)}${unit[1]}` : value.toFixed(0);
};

/** Chance d'au moins un bloc pour un nombre de hashes donne (loi de Poisson). */
function blockOdds(hashes: number, difficulty: number): number {
  if (!(difficulty > 0) || !(hashes > 0)) return 0;
  return 1 - Math.exp(-hashes / (difficulty * 2 ** 32));
}

export async function buildMonthlyReport(args: {
  orgId: string;
  t: Translate;
  lang: 'fr' | 'en';
  from: number;
  to: number;
  /** Pool actuel de chaque mineur, pour la monnaie minee. */
  poolByMiner: Record<string, string | undefined>;
  /** Bilan d'une semaine (lundi, sur les sept jours ecoules) au lieu d'un mois. */
  period?: 'month' | 'week';
  /** Noms distincts des mineurs (« Bitaxe .71 »). */
  names?: Map<string, string>;
}): Promise<string> {
  const { orgId, t, lang, from, to, poolByMiner } = args;
  const week = args.period === 'week';
  const P = week ? { fr: 'de la semaine', en: 'of the week' } : { fr: 'du mois', en: 'of the month' };
  const nameOf = (id: string, fallback: string) => args.names?.get(id) ?? fallback;
  const config = await readDashboardConfig(orgId);
  const miners = config.miners.filter((miner) => miner.enabled);
  const hoursInMonth = Math.round((to - from) / HOUR_MS);

  const fleetByHour = new Map<number, number>();
  const hashesByCoin = new Map<Coin, number>();
  const lines: string[] = [];
  for (const miner of miners) {
    const samples = readTelemetryHourly(miner.id, orgId, from).filter((s) => s.ts < to);
    for (const sample of samples) fleetByHour.set(sample.ts, (fleetByHour.get(sample.ts) ?? 0) + sample.hashrateTHs);
    const coin = coinOfPool(poolByMiner[miner.id]);
    // Une heure resumee = 3600 s au hashrate moyen de l'heure.
    const hashes = samples.reduce((sum, s) => sum + s.hashrateTHs * 1e12 * 3600, 0);
    hashesByCoin.set(coin, (hashesByCoin.get(coin) ?? 0) + hashes);
    const mining = samples.filter((s) => s.hashrateTHs > 0);
    const avg = mining.length ? mining.reduce((sum, s) => sum + s.hashrateTHs, 0) / mining.length : 0;
    const share = hoursInMonth ? Math.round((mining.length / hoursInMonth) * 100) : 0;
    lines.push(`• ${nameOf(miner.id, miner.name)} : ${avg.toFixed(2)} TH/s · ${t(`mesuré ${share} % ${P.fr}`, `measured ${share} % ${P.en}`)}`);
  }

  const sums = [...fleetByHour.values()];
  const fleetAvg = sums.length ? sums.reduce((a, b) => a + b, 0) / sums.length : 0;
  const coverage = hoursInMonth ? Math.round((fleetByHour.size / hoursInMonth) * 100) : 0;

  const energy = await getEnergyBetween(orgId, from, to).catch(() => null);
  const record = readHallOfFame(orgId, 50).topMiners
    .filter((r) => r.bestDiffAt != null && r.bestDiffAt >= from && r.bestDiffAt < to)
    .sort((a, b) => b.bestDiff - a.bestDiff)[0];

  const odds: string[] = [];
  const [btcDiff, bchDiff] = await Promise.all([
    getCryptoData().then((c) => c.difficulty).catch(() => 0),
    getBchDifficulty().catch(() => null),
  ]);
  for (const [coin, hashes] of hashesByCoin) {
    const difficulty = coin === 'BCH' ? bchDiff ?? 0 : coin === 'BTC' ? btcDiff : 0;
    if (!hashes || !difficulty) continue;
    const pct = blockOdds(hashes, difficulty) * 100;
    odds.push(t(`${coin} : ${pct < 0.01 ? '< 0,01' : pct.toFixed(2)} % de chance d’avoir trouvé un bloc`, `${coin}: ${pct < 0.01 ? '< 0.01' : pct.toFixed(2)} % chance of having found a block`));
  }

  const locale = lang === 'fr' ? 'fr-FR' : 'en-GB';
  const day = (ts: number) => new Date(ts).toLocaleDateString(locale, { day: 'numeric', month: 'short' });
  const month = week
    ? t(`la semaine du ${day(from)} au ${day(to - 1)}`, `the week of ${day(from)} to ${day(to - 1)}`)
    : new Date(from).toLocaleDateString(locale, { month: 'long', year: 'numeric' });
  return [
    t(`📅 Bilan de ${month}`, week ? `📅 Report for ${month}` : `📅 ${month} report`),
    t(`Hashrate moyen de la flotte : ${fleetAvg.toFixed(2)} TH/s, mesuré ${coverage} % ${P.fr}.`,
      `Fleet average hashrate: ${fleetAvg.toFixed(2)} TH/s, measured ${coverage} % ${P.en}.`),
    ...(energy ? [t(`Énergie : ${energy.kwh.toFixed(1)} kWh, ${energy.eur.toFixed(2)} €${energy.estimatedKwh > 0.05 ? ` (dont ${energy.estimatedKwh.toFixed(1)} kWh estimés)` : ''}.`,
      `Energy: ${energy.kwh.toFixed(1)} kWh, €${energy.eur.toFixed(2)}${energy.estimatedKwh > 0.05 ? ` (${energy.estimatedKwh.toFixed(1)} kWh estimated)` : ''}.`)] : []),
    ...(record ? [t(`Record ${P.fr} : ${fmtDiff(record.bestDiff)} par ${record.minerName}.`, `Best share ${P.en}: ${fmtDiff(record.bestDiff)} by ${record.minerName}.`)] : []),
    ...odds,
    ...(coverage < 90 ? [t(`⚠️ Une partie ${P.fr} n’a pas été mesurée : l’application était arrêtée.`, `⚠️ Part ${P.en} was not measured: the app was stopped.`)] : []),
    ...lines,
  ].join('\n');
}
