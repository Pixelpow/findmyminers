import type { MinerSnapshot } from './telemetry-store';

export type MaintenanceInsightSeverity = 'info' | 'warning' | 'critical';

export type MaintenanceInsight = {
  id: string;
  severity: MaintenanceInsightSeverity;
  title: string;
  message: string;
};

function average(values: number[]) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function coefficientOfVariation(values: number[]) {
  if (values.length < 2) return 0;
  const mean = average(values);
  if (mean <= 0) return 0;
  const variance = average(values.map((value) => (value - mean) ** 2));
  return Math.sqrt(variance) / mean;
}

/** `lang` : la fiche demande la langue de son interface (rédigé ici, en anglais avant). */
export function computeMaintenanceInsights(snapshots: MinerSnapshot[], lang: 'fr' | 'en' = 'en'): MaintenanceInsight[] {
  const tr = (fr: string, en: string) => (lang === 'fr' ? fr : en);
  if (snapshots.length < 12) {
    return [];
  }

  const recent = snapshots.slice(-24);
  const baseline = snapshots.slice(-200, -24).length ? snapshots.slice(-200, -24) : snapshots.slice(0, -24);

  if (!recent.length || !baseline.length) {
    return [];
  }

  const recentHashrate = average(recent.map((point) => point.hashrateTHs).filter((value) => value > 0));
  const baselineHashrate = average(baseline.map((point) => point.hashrateTHs).filter((value) => value > 0));
  const recentTemp = average(recent.map((point) => point.tempAvg).filter((value) => value > 0));
  const baselineTemp = average(baseline.map((point) => point.tempAvg).filter((value) => value > 0));
  const recentPower = average(recent.map((point) => point.powerW).filter((value) => value > 0));
  const baselinePower = average(baseline.map((point) => point.powerW).filter((value) => value > 0));
  const recentUptime = recent.filter((point) => point.poolAlive).length / recent.length;
  const baselineUptime = baseline.filter((point) => point.poolAlive).length / baseline.length;
  const recentHashrateCv = coefficientOfVariation(recent.map((point) => point.hashrateTHs).filter((value) => value > 0));

  const recentEfficiency = recentPower > 0 ? recentHashrate / recentPower : 0;
  const baselineEfficiency = baselinePower > 0 ? baselineHashrate / baselinePower : 0;
  const efficiencyDropRatio = baselineEfficiency > 0 ? 1 - (recentEfficiency / baselineEfficiency) : 0;
  const temperatureRise = recentTemp - baselineTemp;
  const hashrateDriftRatio = baselineHashrate > 0 ? (recentHashrate - baselineHashrate) / baselineHashrate : 0;
  const insights: MaintenanceInsight[] = [];

  if (temperatureRise >= 5 && Math.abs(hashrateDriftRatio) <= 0.1) {
    insights.push({
      id: 'thermal-drift',
      severity: temperatureRise >= 8 ? 'critical' : 'warning',
      title: tr('Il chauffe plus qu’avant', 'Thermal drift detected'),
      message: tr(
        `Température moyenne en hausse de ${temperatureRise.toFixed(1)} °C à hashrate égal : flux d’air gêné ou poussière, le plus souvent.`,
        `Average temperature up ${temperatureRise.toFixed(1)}°C while hashrate stayed stable. Likely obstructed airflow or dust buildup.`,
      ),
    });
  }

  if (efficiencyDropRatio >= 0.08 && recentPower > 0 && baselinePower > 0) {
    insights.push({
      id: 'efficiency-drop',
      severity: efficiencyDropRatio >= 0.15 ? 'critical' : 'warning',
      title: tr('Rendement en baisse', 'Efficiency degradation'),
      message: tr(
        `Hashrate par watt en baisse de ${(efficiencyDropRatio * 100).toFixed(1)} % par rapport à d’habitude. Vérifie le refroidissement, le mode d’alimentation et les ventilateurs.`,
        `Hashrate per watt dropped ${(efficiencyDropRatio * 100).toFixed(1)}% versus baseline. Check cooling, power mode and fans.`,
      ),
    });
  }

  if (recentHashrateCv >= 0.12) {
    insights.push({
      id: 'hashrate-instability',
      severity: recentHashrateCv >= 0.2 ? 'critical' : 'warning',
      title: tr('Hashrate instable', 'Unstable hashrate'),
      message: tr(
        `Le hashrate varie beaucoup ces derniers temps (${(recentHashrateCv * 100).toFixed(1)} % d’écart) : bridage thermique, pool instable ou réglage à la limite, le plus souvent.`,
        `Recent hashrate variation is high (${(recentHashrateCv * 100).toFixed(1)}% swing). Often points to thermal throttling, an unstable pool, or borderline tuning.`,
      ),
    });
  }

  if (baselineUptime - recentUptime >= 0.08 && recentUptime < 0.95) {
    insights.push({
      id: 'uptime-drop',
      severity: recentUptime < 0.8 ? 'critical' : 'warning',
      title: tr('Connexion au pool moins fiable', 'Reliability drop'),
      message: tr(
        `Connecté au pool ${(recentUptime * 100).toFixed(1)} % du temps récemment, contre ${(baselineUptime * 100).toFixed(1)} % avant. Vérifie le réseau, le pool de secours et l’alimentation.`,
        `Pool uptime over the recent window fell to ${(recentUptime * 100).toFixed(1)}%, down from ${(baselineUptime * 100).toFixed(1)}% before. Check network, pool failover and power.`,
      ),
    });
  }

  if (!insights.length && recent.length >= 24 && recentTemp > 0 && recentHashrate > 0) {
    insights.push({
      id: 'healthy-baseline',
      severity: 'info',
      title: tr('Rien à signaler', 'No maintenance signal'),
      message: tr(
        'Température, rendement et connexion récents stables par rapport à ses habitudes.',
        'Recent thermal, efficiency and uptime are stable versus the miner baseline.',
      ),
    });
  }

  return insights;
}