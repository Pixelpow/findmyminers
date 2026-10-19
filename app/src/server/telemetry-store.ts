import {
  appendTelemetryPoint,
  readFirstHourlyTs,
  readFirstTelemetryTs,
  readHourlyCoverageEnd,
  readTelemetryHourlySince,
  readLatestTelemetryPoint,
  readRecentTelemetryPoints,
  readTelemetryPoints,
  readTelemetrySince as readTelemetrySinceRows,
} from './app-store-db';

export type MinerSnapshot = {
  ts: number;
  hashrateTHs: number;
  tempAvg: number;
  tempMax: number;
  powerW: number;
  bestShare: number;
  lastDiff: number;
  diffAccepted: number;
  diffRejected: number;
  stale: number;
  rejected: number;
  accepted: number;
  hardwareErrors: number;
  poolAlive: boolean;
  /** Mesures complementaires, quand le pilote les connait (fiche mineur). */
  fanRpm?: number;
  frequencyMHz?: number;
  coreVoltageMV?: number;
  /** Regulateur de tension (AxeOS). */
  vrTemp?: number;
  /** Hashrate attendu d'apres la frequence et le nombre de coeurs (AxeOS). */
  expectedTHs?: number;
};

const lastPersistByMiner: Record<string, number> = {};

export async function readTelemetry(minerId = 'findmyminers-main', orgId = 'public'): Promise<MinerSnapshot[]> {
  const effectiveOrgId = orgId || 'public';
  return readTelemetryPoints(effectiveOrgId, minerId);
}

/** Points depuis `sinceTs` : lecture bornee, sans charger tout l'historique. */
export async function readTelemetrySince(minerId: string, orgId: string, sinceTs: number): Promise<MinerSnapshot[]> {
  return readTelemetrySinceRows(orgId || 'public', minerId, sinceTs);
}

/** Moyennes horaires depuis `sinceTs` (resume garde sans limite, voir app-store-db). */
export function readTelemetryHourly(minerId: string, orgId: string, sinceTs: number): MinerSnapshot[] {
  return readTelemetryHourlySince(orgId || 'public', minerId, sinceTs);
}

/** Fin de la derniere heure resumee d'un mineur, ou null. */
export function readHourlyEnd(minerId: string, orgId: string): number | null {
  return readHourlyCoverageEnd(orgId || 'public', minerId);
}

/** Premiere heure resumee d'un mineur, ou null. */
export function readFirstHourly(minerId: string, orgId: string): number | null {
  return readFirstHourlyTs(orgId || 'public', minerId);
}

/** Les `limit` derniers points. */
export async function readRecentTelemetry(minerId: string, orgId: string, limit: number): Promise<MinerSnapshot[]> {
  return readRecentTelemetryPoints(orgId || 'public', minerId, limit);
}

/** Date de la premiere mesure encore conservee d'un mineur, ou null. */
export function readFirstTelemetry(minerId: string, orgId: string): number | null {
  return readFirstTelemetryTs(orgId || 'public', minerId);
}

/** Le dernier point connu, ou null. */
export async function readLatestTelemetry(minerId: string, orgId: string): Promise<MinerSnapshot | null> {
  return readLatestTelemetryPoint(orgId || 'public', minerId);
}

/**
 * Total d'un compteur cumulatif (parts acceptees, rejetees…) sur une serie.
 * Les mineurs exposent un cumul depuis leur demarrage : additionner les
 * valeurs, comme avant, comptait chaque part des centaines de fois. On somme
 * les increments, et un redemarrage (compteur qui retombe) repart de zero.
 */
export function sumCounterDeltas(values: number[]): number {
  let total = 0;
  for (let i = 1; i < values.length; i++) {
    const delta = values[i] - values[i - 1];
    total += delta >= 0 ? delta : values[i];
  }
  return total;
}

export async function appendTelemetry(minerId: string, snapshot: MinerSnapshot, orgId = 'public'): Promise<void> {
  const effectiveOrgId = orgId || 'public';
  const now = Date.now();
  const persistKey = `${effectiveOrgId}:${minerId}`;
  const lastPersist = lastPersistByMiner[persistKey] ?? 0;
  if (now - lastPersist < 20_000) return;
  lastPersistByMiner[persistKey] = now;

  appendTelemetryPoint(effectiveOrgId, minerId, snapshot);
}

export function rangeToMs(range: string): number {
  switch (range) {
    case '1h':
      return 60 * 60 * 1000;
    case '6h':
      return 6 * 60 * 60 * 1000;
    case '24h':
      return 24 * 60 * 60 * 1000;
    case '7d':
      return 7 * 24 * 60 * 60 * 1000;
    case '30d':
      return 30 * 24 * 60 * 60 * 1000;
    default:
      return 24 * 60 * 60 * 1000;
  }
}

export function getPointsForRange(points: MinerSnapshot[], range: string): MinerSnapshot[] {
  const windowMs = rangeToMs(range);
  const minTs = Date.now() - windowMs;
  return points.filter((point) => point.ts >= minTs);
}

export function average(values: number[]): number {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
