import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import type { AlertEvent } from './alert-history';
import type { MinerEvent } from './event-history';
import type { MinerSnapshot } from './telemetry-store';

type PushSubscriptionRecord = {
  endpoint: string;
  keys?: {
    p256dh?: string;
    auth?: string;
  };
};

const DATA_DIR = path.join(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'app-store.sqlite');
const MAX_EVENTS = 5_000;

/**
 * Retention de la telemetrie. L'ancien plafond de 12 000 points par mineur ne
 * couvrait que 2,8 jours (un point toutes les 20 s), alors que l'interface
 * propose 7 et 30 jours. On garde desormais :
 *   - la pleine resolution (20 s) sur les 48 dernieres heures ;
 *   - un point par tranche de 5 minutes au-dela, jusqu'a 31 jours.
 * Soit environ 17 000 lignes par mineur pour un mois complet.
 */
const FULL_RESOLUTION_MS = 48 * 60 * 60 * 1000;
const RETENTION_MS = 31 * 24 * 60 * 60 * 1000;
const THINNED_BUCKET_MS = 5 * 60 * 1000;
const COMPACTION_INTERVAL_MS = 10 * 60 * 1000;
const lastCompactionByMiner = new Map<string, number>();

let db: DatabaseSync | null = null;
const importedTelemetryKeys = new Set<string>();
const importedMinerEventOrgs = new Set<string>();
const importedAlertOrgs = new Set<string>();

function getDb() {
  if (db) return db;

  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(DB_PATH);
  // WAL : les lectures ne bloquent plus les ecritures, et une ecriture coute
  // un ajout au journal au lieu d'une reecriture synchronisee de la page.
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  } catch {
    // Base ouverte en meme temps par un autre processus : on reste en mode
    // par defaut, sans consequence sur les donnees.
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS telemetry_points (
      org_id TEXT NOT NULL,
      miner_id TEXT NOT NULL,
      ts INTEGER NOT NULL,
      hashrate_ths REAL NOT NULL,
      temp_avg REAL NOT NULL,
      temp_max REAL NOT NULL,
      power_w REAL NOT NULL,
      best_share REAL NOT NULL,
      last_diff REAL NOT NULL,
      diff_accepted REAL NOT NULL,
      diff_rejected REAL NOT NULL,
      stale REAL NOT NULL,
      rejected REAL NOT NULL,
      accepted REAL NOT NULL,
      hardware_errors REAL NOT NULL,
      pool_alive INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_telemetry_org_miner_ts ON telemetry_points (org_id, miner_id, ts);

    CREATE TABLE IF NOT EXISTS miner_events (
      org_id TEXT NOT NULL,
      ts INTEGER NOT NULL,
      type TEXT NOT NULL,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      miner_id TEXT NOT NULL,
      miner_name TEXT NOT NULL,
      message TEXT NOT NULL,
      metadata_json TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_miner_events_org_miner_ts ON miner_events (org_id, miner_id, ts);

    CREATE TABLE IF NOT EXISTS alert_events (
      org_id TEXT NOT NULL,
      ts INTEGER NOT NULL,
      type TEXT NOT NULL,
      miner_id TEXT NOT NULL,
      miner_name TEXT NOT NULL,
      message TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_alert_events_org_ts ON alert_events (org_id, ts);

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      org_id TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      subscription_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (org_id, endpoint)
    );

    CREATE TABLE IF NOT EXISTS agent_commands (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      agent_id TEXT,
      miner_id TEXT NOT NULL,
      miner_ip TEXT NOT NULL,
      miner_port INTEGER NOT NULL,
      protocol TEXT NOT NULL,
      action TEXT NOT NULL,
      value TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_agent_commands_org_status ON agent_commands (org_id, status, created_at);
  `);

  detectTelemetryExtras(db);
  ensureHourlyTable(db);
  ensureMetaTable(db);
  return db;
}

/**
 * Reperes durables, hors des tables d'evenements : l'ancien journal d'alertes
 * deja importe (un journal vide, tout efface, ne le fait pas revenir) et la
 * date du dernier envoi de chaque type d'alerte (un rapport efface du journal
 * ne repart pas). Jamais cree ni ecrit en DEMO_MODE, comme telemetry_hourly.
 */
let hasMetaTable = false;

function ensureMetaTable(database: DatabaseSync) {
  if (process.env.DEMO_MODE !== '1') {
    database.exec('CREATE TABLE IF NOT EXISTS store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  }
  hasMetaTable = Boolean(
    database.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'store_meta'`).get(),
  );
}

function readMeta(key: string): string | null {
  const database = getDb();
  if (!hasMetaTable) return null;
  return database.prepare('SELECT value FROM store_meta WHERE key = ?').get<{ value: string }>(key)?.value ?? null;
}

function writeMeta(key: string, value: string) {
  const database = getDb();
  if (!hasMetaTable || process.env.DEMO_MODE === '1') return;
  database.prepare('INSERT INTO store_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

/**
 * Resume horaire de la telemetrie, garde sans limite : c'est lui qui permet
 * les periodes « 30 j » et « Tout » (les points bruts disparaissent apres
 * 31 jours). Une ligne par mineur et par heure, environ 9 000 par an et par
 * mineur. Rempli a la compaction (voir rollupTelemetryHours).
 *
 * Jamais cree en DEMO_MODE : la demonstration partage la base de
 * l'utilisateur et ne doit pas la modifier.
 */
const HOUR_MS = 60 * 60 * 1000;
let hasHourlyTable = false;

function ensureHourlyTable(database: DatabaseSync) {
  if (process.env.DEMO_MODE !== '1') {
    database.exec(`
      CREATE TABLE IF NOT EXISTS telemetry_hourly (
        org_id TEXT NOT NULL,
        miner_id TEXT NOT NULL,
        hour_ts INTEGER NOT NULL,
        samples INTEGER NOT NULL,
        hashrate_ths REAL,
        temp_avg REAL,
        temp_max REAL,
        power_w REAL,
        fan_rpm REAL,
        frequency_mhz REAL,
        core_voltage_mv REAL,
        vr_temp REAL,
        expected_ths REAL,
        pool_alive_ratio REAL,
        PRIMARY KEY (org_id, miner_id, hour_ts)
      );
    `);
  }
  hasHourlyTable = Boolean(
    database.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'telemetry_hourly'`).get(),
  );
}

/** Colonnes ajoutees a telemetry_points apres coup, pour la fiche mineur. */
const EXTRA_COLUMNS = [
  ['fan_rpm', 'fanRpm'],
  ['frequency_mhz', 'frequencyMHz'],
  ['core_voltage_mv', 'coreVoltageMV'],
  ['vr_temp', 'vrTemp'],
  ['expected_ths', 'expectedTHs'],
] as const;
let hasExtraColumns = false;

/**
 * Ajoute les colonnes manquantes : nulles pour les lignes deja enregistrees,
 * sans reecrire la table. Jamais en DEMO_MODE : la demonstration partage la
 * base de l'utilisateur et ne doit pas la modifier ; elle lit alors sans ces
 * colonnes si elles n'existent pas encore.
 */
function detectTelemetryExtras(database: DatabaseSync) {
  const existing = new Set(
    database.prepare('PRAGMA table_info(telemetry_points)').all<{ name: string }>().map((column) => column.name),
  );
  if (process.env.DEMO_MODE !== '1') {
    for (const [column] of EXTRA_COLUMNS) {
      if (existing.has(column)) continue;
      database.exec(`ALTER TABLE telemetry_points ADD COLUMN ${column} REAL`);
      existing.add(column);
    }
  }
  hasExtraColumns = EXTRA_COLUMNS.every(([column]) => existing.has(column));
}

export type AgentCommandRow = {
  id: string;
  org_id: string;
  agent_id: string | null;
  miner_id: string;
  miner_ip: string;
  miner_port: number;
  protocol: string;
  action: string;
  value: string | null;
  status: string;
  error: string | null;
  created_at: number;
  updated_at: number;
};

export function insertAgentCommand(row: Omit<AgentCommandRow, 'status' | 'error' | 'updated_at'> & { created_at: number }) {
  const database = getDb();
  database.prepare(`
    INSERT INTO agent_commands (id, org_id, agent_id, miner_id, miner_ip, miner_port, protocol, action, value, status, error, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?)
  `).run(
    row.id, row.org_id, row.agent_id, row.miner_id, row.miner_ip, row.miner_port,
    row.protocol, row.action, row.value, row.created_at, row.created_at,
  );
}

/** Atomically claim up to `limit` pending commands for an org/agent. */
export function claimAgentCommands(orgId: string, agentId: string | null, limit = 20): AgentCommandRow[] {
  const database = getDb();
  const rows = database.prepare(`
    SELECT * FROM agent_commands
    WHERE org_id = ? AND status = 'pending' AND (agent_id IS NULL OR agent_id = ?)
    ORDER BY created_at ASC
    LIMIT ?
  `).all<AgentCommandRow>(orgId, agentId, limit);

  if (rows.length) {
    const now = Date.now();
    const mark = database.prepare(`UPDATE agent_commands SET status = 'claimed', updated_at = ? WHERE id = ?`);
    for (const row of rows) mark.run(now, row.id);
  }
  return rows;
}

export function ackAgentCommand(orgId: string, id: string, success: boolean, error?: string) {
  const database = getDb();
  database.prepare(`
    UPDATE agent_commands SET status = ?, error = ?, updated_at = ? WHERE org_id = ? AND id = ?
  `).run(success ? 'done' : 'error', error || null, Date.now(), orgId, id);
}

/** Housekeeping: drop commands older than `maxAgeMs` (default 1h). */
export function pruneAgentCommands(maxAgeMs = 60 * 60 * 1000) {
  const database = getDb();
  database.prepare(`DELETE FROM agent_commands WHERE created_at < ?`).run(Date.now() - maxAgeMs);
}

function historyFileFor(orgId: string, minerId: string) {
  return path.join(DATA_DIR, `telemetry-history-${orgId}-${minerId}.json`);
}

function minerEventsFileFor(orgId: string) {
  return path.join(DATA_DIR, `miner-events-${orgId}.json`);
}

function alertFileFor(orgId: string) {
  return path.join(DATA_DIR, `alert-history-${orgId}.json`);
}

function readJsonFile<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
  } catch {
    return null;
  }
}

function importTelemetryIfNeeded(orgId: string, minerId: string) {
  const importKey = `${orgId}:${minerId}`;
  if (importedTelemetryKeys.has(importKey)) return;
  importedTelemetryKeys.add(importKey);

  const database = getDb();
  const existingCount = database.prepare('SELECT COUNT(1) AS count FROM telemetry_points WHERE org_id = ? AND miner_id = ?').get<{ count: number }>(orgId, minerId)?.count || 0;
  if (existingCount > 0) return;

  const rows = readJsonFile<MinerSnapshot[]>(historyFileFor(orgId, minerId));
  if (!Array.isArray(rows) || !rows.length) return;

  const insert = database.prepare(`
    INSERT INTO telemetry_points (
      org_id, miner_id, ts, hashrate_ths, temp_avg, temp_max, power_w,
      best_share, last_diff, diff_accepted, diff_rejected, stale, rejected,
      accepted, hardware_errors, pool_alive
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  database.exec('BEGIN');
  try {
    for (const row of rows) {
      insert.run(
        orgId,
        minerId,
        row.ts,
        row.hashrateTHs,
        row.tempAvg,
        row.tempMax,
        row.powerW,
        row.bestShare,
        row.lastDiff,
        row.diffAccepted,
        row.diffRejected,
        row.stale,
        row.rejected,
        row.accepted,
        row.hardwareErrors,
        row.poolAlive ? 1 : 0,
      );
    }
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function importMinerEventsIfNeeded(orgId: string) {
  if (importedMinerEventOrgs.has(orgId)) return;
  importedMinerEventOrgs.add(orgId);

  const database = getDb();
  const existingCount = database.prepare('SELECT COUNT(1) AS count FROM miner_events WHERE org_id = ?').get<{ count: number }>(orgId)?.count || 0;
  if (existingCount > 0) return;

  const events = readJsonFile<MinerEvent[]>(minerEventsFileFor(orgId));
  if (!Array.isArray(events) || !events.length) return;

  const insert = database.prepare(`
    INSERT INTO miner_events (org_id, ts, type, category, severity, miner_id, miner_name, message, metadata_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  database.exec('BEGIN');
  try {
    for (const event of events) {
      insert.run(
        orgId,
        event.ts,
        event.type,
        event.category,
        event.severity,
        event.minerId,
        event.minerName,
        event.message,
        event.metadata ? JSON.stringify(event.metadata) : null,
      );
    }
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function importAlertsIfNeeded(orgId: string) {
  if (importedAlertOrgs.has(orgId)) return;
  importedAlertOrgs.add(orgId);

  const database = getDb();
  // Une fois pour toutes : un journal vide parce qu'on l'a efface ne fait pas
  // revenir l'ancien fichier au redemarrage suivant.
  const marker = `alerts-imported:${orgId}`;
  if (readMeta(marker)) return;
  const existingCount = database.prepare('SELECT COUNT(1) AS count FROM alert_events WHERE org_id = ?').get<{ count: number }>(orgId)?.count || 0;
  const events = existingCount > 0 ? null : readJsonFile<AlertEvent[]>(alertFileFor(orgId));
  if (!Array.isArray(events) || !events.length) {
    writeMeta(marker, '1');
    return;
  }

  const insert = database.prepare(`
    INSERT INTO alert_events (org_id, ts, type, miner_id, miner_name, message, resolved)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  database.exec('BEGIN');
  try {
    for (const event of events) {
      insert.run(orgId, event.ts, event.type, event.minerId, event.minerName, event.message, event.resolved ? 1 : 0);
    }
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
  writeMeta(marker, '1');
}

type TelemetryRow = {
  ts: number;
  hashrate_ths: number;
  temp_avg: number;
  temp_max: number;
  power_w: number;
  best_share: number;
  last_diff: number;
  diff_accepted: number;
  diff_rejected: number;
  stale: number;
  rejected: number;
  accepted: number;
  hardware_errors: number;
  pool_alive: number;
} & Partial<Record<(typeof EXTRA_COLUMNS)[number][0], number | null>>;

const BASE_COLUMNS = `ts, hashrate_ths, temp_avg, temp_max, power_w, best_share, last_diff,
           diff_accepted, diff_rejected, stale, rejected, accepted, hardware_errors, pool_alive`;

/** Colonnes lues : les complementaires seulement si la base les a deja. */
function telemetryColumns(): string {
  return hasExtraColumns ? `${BASE_COLUMNS}, ${EXTRA_COLUMNS.map(([column]) => column).join(', ')}` : BASE_COLUMNS;
}

/** Points d'un mineur depuis `sinceTs` (inclus), du plus ancien au plus recent. */
export function readTelemetrySince(orgId: string, minerId: string, sinceTs: number): MinerSnapshot[] {
  importTelemetryIfNeeded(orgId, minerId);
  const rows = getDb().prepare(`
    SELECT ${telemetryColumns()}
    FROM telemetry_points
    WHERE org_id = ? AND miner_id = ? AND ts >= ?
    ORDER BY ts ASC
  `).all<TelemetryRow>(orgId, minerId, sinceTs);
  return rows.map(rowToSnapshot);
}

/**
 * Consommation mesuree d'un mineur entre deux instants, [ts, W] du plus ancien
 * au plus recent : de quoi integrer l'energie sans charger tous les champs.
 */
export function readPowerSamples(orgId: string, minerId: string, fromTs: number, toTs: number): Array<[number, number]> {
  importTelemetryIfNeeded(orgId, minerId);
  const rows = getDb().prepare(`
    SELECT ts, power_w
    FROM telemetry_points
    WHERE org_id = ? AND miner_id = ? AND ts >= ? AND ts < ?
    ORDER BY ts ASC
  `).all<{ ts: number; power_w: number }>(orgId, minerId, fromTs, toTs);
  return rows.map((row) => [row.ts, row.power_w]);
}

/** Date de la toute premiere mesure d'un mineur (encore conservee), ou null. */
export function readFirstTelemetryTs(orgId: string, minerId: string): number | null {
  importTelemetryIfNeeded(orgId, minerId);
  const row = getDb().prepare(`
    SELECT MIN(ts) AS first FROM telemetry_points WHERE org_id = ? AND miner_id = ?
  `).get<{ first: number | null }>(orgId, minerId);
  return row?.first ?? null;
}

/** Les `limit` derniers points d'un mineur, du plus ancien au plus recent. */
export function readRecentTelemetryPoints(orgId: string, minerId: string, limit: number): MinerSnapshot[] {
  importTelemetryIfNeeded(orgId, minerId);
  const rows = getDb().prepare(`
    SELECT ${telemetryColumns()}
    FROM telemetry_points
    WHERE org_id = ? AND miner_id = ?
    ORDER BY ts DESC
    LIMIT ?
  `).all<TelemetryRow>(orgId, minerId, limit);
  return rows.reverse().map(rowToSnapshot);
}

/** Le dernier point connu d'un mineur, ou null. */
export function readLatestTelemetryPoint(orgId: string, minerId: string): MinerSnapshot | null {
  return readRecentTelemetryPoints(orgId, minerId, 1)[0] ?? null;
}

function rowToSnapshot(row: TelemetryRow): MinerSnapshot {
  const snapshot: MinerSnapshot = {
    ts: row.ts,
    hashrateTHs: row.hashrate_ths,
    tempAvg: row.temp_avg,
    tempMax: row.temp_max,
    powerW: row.power_w,
    bestShare: row.best_share,
    lastDiff: row.last_diff,
    diffAccepted: row.diff_accepted,
    diffRejected: row.diff_rejected,
    stale: row.stale,
    rejected: row.rejected,
    accepted: row.accepted,
    hardwareErrors: row.hardware_errors,
    poolAlive: !!row.pool_alive,
  };
  // Mesures complementaires : absentes des anciennes lignes et de certains pilotes.
  for (const [column, key] of EXTRA_COLUMNS) {
    const value = row[column];
    if (value != null && Number.isFinite(value)) snapshot[key] = value;
  }
  return snapshot;
}

export function readTelemetryPoints(orgId: string, minerId: string): MinerSnapshot[] {
  importTelemetryIfNeeded(orgId, minerId);
  const rows = getDb().prepare(`
    SELECT ${telemetryColumns()}
    FROM telemetry_points
    WHERE org_id = ? AND miner_id = ?
    ORDER BY ts ASC
  `).all<TelemetryRow>(orgId, minerId);
  return rows.map(rowToSnapshot);
}

/** Valeur d'une mesure complementaire pour l'insertion : null si inconnue ou nulle. */
function extraValue(snapshot: MinerSnapshot, key: (typeof EXTRA_COLUMNS)[number][1]): number | null {
  const value = snapshot[key];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

export function appendTelemetryPoint(orgId: string, minerId: string, snapshot: MinerSnapshot) {
  importTelemetryIfNeeded(orgId, minerId);
  const database = getDb();

  const extras: ReadonlyArray<(typeof EXTRA_COLUMNS)[number]> = hasExtraColumns ? EXTRA_COLUMNS : [];
  database.prepare(`
    INSERT INTO telemetry_points (
      org_id, miner_id, ts, hashrate_ths, temp_avg, temp_max, power_w,
      best_share, last_diff, diff_accepted, diff_rejected, stale, rejected,
      accepted, hardware_errors, pool_alive${extras.map(([column]) => `, ${column}`).join('')}
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${extras.map(() => ', ?').join('')})
  `).run(
    orgId,
    minerId,
    snapshot.ts,
    snapshot.hashrateTHs,
    snapshot.tempAvg,
    snapshot.tempMax,
    snapshot.powerW,
    snapshot.bestShare,
    snapshot.lastDiff,
    snapshot.diffAccepted,
    snapshot.diffRejected,
    snapshot.stale,
    snapshot.rejected,
    snapshot.accepted,
    snapshot.hardwareErrors,
    snapshot.poolAlive ? 1 : 0,
    ...extras.map(([, key]) => extraValue(snapshot, key)),
  );

  compactTelemetryIfDue(orgId, minerId);
}

/**
 * Retention (voir FULL_RESOLUTION_MS) : au plus une fois toutes les 10 minutes
 * par mineur, plutot qu'une suppression a chaque insertion comme avant.
 */
function compactTelemetryIfDue(orgId: string, minerId: string) {
  const key = `${orgId}:${minerId}`;
  const now = Date.now();
  if (now - (lastCompactionByMiner.get(key) ?? 0) < COMPACTION_INTERVAL_MS) return;
  lastCompactionByMiner.set(key, now);

  const database = getDb();
  // Les heures terminees d'abord, tant que leurs points sont en pleine resolution.
  rollupTelemetryHours(database, orgId, minerId, now);
  database.prepare('DELETE FROM telemetry_points WHERE org_id = ? AND miner_id = ? AND ts < ?')
    .run(orgId, minerId, now - RETENTION_MS);

  // Au-dela de 48 h : un seul point (le dernier) par tranche de 5 minutes.
  const thinBefore = now - FULL_RESOLUTION_MS;
  database.prepare(`
    DELETE FROM telemetry_points
    WHERE org_id = ? AND miner_id = ? AND ts < ?
      AND rowid NOT IN (
        SELECT MAX(rowid) FROM telemetry_points
        WHERE org_id = ? AND miner_id = ? AND ts < ?
        GROUP BY CAST(ts / ? AS INTEGER)
      )
  `).run(orgId, minerId, thinBefore, orgId, minerId, thinBefore, THINNED_BUCKET_MS);
}

/**
 * Resume les heures terminees depuis la derniere resumee. Au premier passage,
 * reprend tout ce que la table brute garde encore (31 jours).
 * Moyennes comme celles des courbes : hashrate sur toutes les mesures, le
 * reste en ignorant les zeros (capteur absent).
 */
function rollupTelemetryHours(database: DatabaseSync, orgId: string, minerId: string, now: number) {
  if (!hasHourlyTable) return;
  const last = database.prepare('SELECT MAX(hour_ts) AS last FROM telemetry_hourly WHERE org_id = ? AND miner_id = ?')
    .get<{ last: number | null }>(orgId, minerId)?.last;
  const from = last != null ? last + HOUR_MS : 0;
  const to = Math.floor(now / HOUR_MS) * HOUR_MS;
  if (to <= from) return;
  const avgPositive = (column: string) => `AVG(CASE WHEN ${column} > 0 THEN ${column} END)`;
  const extra = (column: string) => (hasExtraColumns ? avgPositive(column) : 'NULL');
  database.prepare(`
    INSERT OR REPLACE INTO telemetry_hourly (
      org_id, miner_id, hour_ts, samples, hashrate_ths, temp_avg, temp_max, power_w,
      fan_rpm, frequency_mhz, core_voltage_mv, vr_temp, expected_ths, pool_alive_ratio
    )
    SELECT org_id, miner_id, (ts / ${HOUR_MS}) * ${HOUR_MS} AS hour_ts, COUNT(*),
      AVG(hashrate_ths), ${avgPositive('temp_avg')}, ${avgPositive('temp_max')}, ${avgPositive('power_w')},
      ${extra('fan_rpm')}, ${extra('frequency_mhz')}, ${extra('core_voltage_mv')}, ${extra('vr_temp')}, ${extra('expected_ths')},
      AVG(pool_alive)
    FROM telemetry_points
    WHERE org_id = ? AND miner_id = ? AND ts >= ? AND ts < ?
    GROUP BY hour_ts
  `).run(orgId, minerId, from, to);
}

type HourlyRow = {
  hour_ts: number;
  hashrate_ths: number | null;
  temp_avg: number | null;
  temp_max: number | null;
  power_w: number | null;
  fan_rpm: number | null;
  frequency_mhz: number | null;
  core_voltage_mv: number | null;
  vr_temp: number | null;
  expected_ths: number | null;
  pool_alive_ratio: number | null;
};

/**
 * Moyennes horaires d'un mineur depuis `sinceTs`, en mesures datees du milieu
 * de leur heure : les courbes les traitent comme des points ordinaires.
 */
export function readTelemetryHourlySince(orgId: string, minerId: string, sinceTs: number): MinerSnapshot[] {
  const database = getDb();
  if (!hasHourlyTable) return [];
  const rows = database.prepare(`
    SELECT hour_ts, hashrate_ths, temp_avg, temp_max, power_w, fan_rpm, frequency_mhz,
           core_voltage_mv, vr_temp, expected_ths, pool_alive_ratio
    FROM telemetry_hourly
    WHERE org_id = ? AND miner_id = ? AND hour_ts >= ?
    ORDER BY hour_ts ASC
  `).all<HourlyRow>(orgId, minerId, Math.floor(sinceTs / HOUR_MS) * HOUR_MS);
  return rows.map((row) => {
    const snapshot: MinerSnapshot = {
      ts: row.hour_ts + HOUR_MS / 2,
      hashrateTHs: row.hashrate_ths ?? 0,
      tempAvg: row.temp_avg ?? 0,
      tempMax: row.temp_max ?? 0,
      powerW: row.power_w ?? 0,
      bestShare: 0,
      lastDiff: 0,
      diffAccepted: 0,
      diffRejected: 0,
      stale: 0,
      rejected: 0,
      accepted: 0,
      hardwareErrors: 0,
      poolAlive: (row.pool_alive_ratio ?? 0) >= 0.5,
    };
    if (row.fan_rpm) snapshot.fanRpm = row.fan_rpm;
    if (row.frequency_mhz) snapshot.frequencyMHz = row.frequency_mhz;
    if (row.core_voltage_mv) snapshot.coreVoltageMV = row.core_voltage_mv;
    if (row.vr_temp) snapshot.vrTemp = row.vr_temp;
    if (row.expected_ths) snapshot.expectedTHs = row.expected_ths;
    return snapshot;
  });
}

/** Fin de la derniere heure resumee d'un mineur (ms), ou null. */
export function readHourlyCoverageEnd(orgId: string, minerId: string): number | null {
  const database = getDb();
  if (!hasHourlyTable) return null;
  const last = database.prepare('SELECT MAX(hour_ts) AS last FROM telemetry_hourly WHERE org_id = ? AND miner_id = ?')
    .get<{ last: number | null }>(orgId, minerId)?.last;
  return last != null ? last + HOUR_MS : null;
}

/** Premiere heure resumee d'un mineur (ms), ou null. */
export function readFirstHourlyTs(orgId: string, minerId: string): number | null {
  const database = getDb();
  if (!hasHourlyTable) return null;
  return database.prepare('SELECT MIN(hour_ts) AS first FROM telemetry_hourly WHERE org_id = ? AND miner_id = ?')
    .get<{ first: number | null }>(orgId, minerId)?.first ?? null;
}

export function readMinerEventRows(orgId: string): MinerEvent[] {
  importMinerEventsIfNeeded(orgId);
  const database = getDb();
  const rows = database.prepare(`
    SELECT ts, type, category, severity, miner_id, miner_name, message, metadata_json
    FROM miner_events
    WHERE org_id = ?
    ORDER BY ts ASC
  `).all<{
    ts: number;
    type: string;
    category: MinerEvent['category'];
    severity: MinerEvent['severity'];
    miner_id: string;
    miner_name: string;
    message: string;
    metadata_json: string | null;
  }>(orgId);

  return rows.map((row) => ({
    ts: row.ts,
    type: row.type,
    category: row.category,
    severity: row.severity,
    minerId: row.miner_id,
    minerName: row.miner_name,
    message: row.message,
    metadata: row.metadata_json ? JSON.parse(row.metadata_json) as MinerEvent['metadata'] : undefined,
  }));
}

export function appendMinerEventRow(orgId: string, event: MinerEvent) {
  importMinerEventsIfNeeded(orgId);
  const database = getDb();
  database.prepare(`
    INSERT INTO miner_events (org_id, ts, type, category, severity, miner_id, miner_name, message, metadata_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(orgId, event.ts, event.type, event.category, event.severity, event.minerId, event.minerName, event.message, event.metadata ? JSON.stringify(event.metadata) : null);

  database.prepare(`
    DELETE FROM miner_events
    WHERE rowid IN (
      SELECT rowid FROM miner_events
      WHERE org_id = ?
      ORDER BY ts DESC
      LIMIT -1 OFFSET ?
    )
  `).run(orgId, MAX_EVENTS);
}

export function readAlertEventRows(orgId: string): AlertEvent[] {
  importAlertsIfNeeded(orgId);
  const database = getDb();
  const rows = database.prepare(`
    SELECT ts, type, miner_id, miner_name, message, resolved
    FROM alert_events
    WHERE org_id = ?
    ORDER BY ts ASC
  `).all<{
    ts: number;
    type: AlertEvent['type'];
    miner_id: string;
    miner_name: string;
    message: string;
    resolved: number;
  }>(orgId);

  return rows.map((row) => ({
    ts: row.ts,
    type: row.type,
    minerId: row.miner_id,
    minerName: row.miner_name,
    message: row.message,
    resolved: !!row.resolved,
  }));
}

/** Date du dernier envoi d'un type d'alerte, ou null. */
export function readLastAlertEventTs(orgId: string, type: AlertEvent['type']): number | null {
  importAlertsIfNeeded(orgId);
  const row = getDb().prepare(`SELECT MAX(ts) AS last FROM alert_events WHERE org_id = ? AND type = ?`).get<{ last: number | null }>(orgId, type);
  // Un envoi efface du journal compte toujours (voir store_meta).
  const kept = Number(readMeta(`last-alert:${orgId}:${type}`)) || null;
  const last = row?.last ?? null;
  return last === null ? kept : kept === null ? last : Math.max(last, kept);
}

export function appendAlertEventRow(orgId: string, event: AlertEvent) {
  importAlertsIfNeeded(orgId);
  const database = getDb();
  database.prepare(`
    INSERT INTO alert_events (org_id, ts, type, miner_id, miner_name, message, resolved)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(orgId, event.ts, event.type, event.minerId, event.minerName, event.message, event.resolved ? 1 : 0);
  writeMeta(`last-alert:${orgId}:${event.type}`, String(event.ts));

  database.prepare(`
    DELETE FROM alert_events
    WHERE rowid IN (
      SELECT rowid FROM alert_events
      WHERE org_id = ?
      ORDER BY ts DESC
      LIMIT -1 OFFSET ?
    )
  `).run(orgId, MAX_EVENTS);
}

/** Un envoi du journal d'alertes : sa date, son type et son mineur le designent. */
export type AlertEventRef = { ts: number; type: string; minerId: string };

/** Efface ces envois du journal ; rend le nombre de lignes effacees. */
export function deleteAlertEventRows(orgId: string, refs: AlertEventRef[]): number {
  importAlertsIfNeeded(orgId);
  const database = getDb();
  const remove = database.prepare('DELETE FROM alert_events WHERE org_id = ? AND ts = ? AND type = ? AND miner_id = ?');
  let deleted = 0;
  database.exec('BEGIN');
  try {
    for (const ref of refs) deleted += Number(remove.run(orgId, ref.ts, ref.type, ref.minerId).changes);
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
  return deleted;
}

/** Vide le journal d'alertes de l'organisation ; rend le nombre de lignes effacees. */
export function clearAlertEventRows(orgId: string): number {
  importAlertsIfNeeded(orgId);
  return Number(getDb().prepare('DELETE FROM alert_events WHERE org_id = ?').run(orgId).changes);
}

/** Ferme les alertes encore ouvertes d'un type, pour un mineur. */
export function resolveAlertEventRows(orgId: string, minerId: string, type: string) {
  importAlertsIfNeeded(orgId);
  getDb().prepare(`
    UPDATE alert_events SET resolved = 1
    WHERE org_id = ? AND miner_id = ? AND type = ? AND resolved = 0
  `).run(orgId, minerId, type);
}

export function savePushSubscription(orgId: string, subscription: PushSubscriptionRecord) {
  const database = getDb();
  const now = Date.now();
  database.prepare(`
    INSERT INTO push_subscriptions (org_id, endpoint, subscription_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(org_id, endpoint) DO UPDATE SET
      subscription_json = excluded.subscription_json,
      updated_at = excluded.updated_at
  `).run(orgId, subscription.endpoint, JSON.stringify(subscription), now, now);
}

export function deletePushSubscription(orgId: string, endpoint: string) {
  const database = getDb();
  database.prepare('DELETE FROM push_subscriptions WHERE org_id = ? AND endpoint = ?').run(orgId, endpoint);
}

export function listPushSubscriptions(orgId: string): PushSubscriptionRecord[] {
  const database = getDb();
  const rows = database.prepare('SELECT subscription_json FROM push_subscriptions WHERE org_id = ?').all<{ subscription_json: string }>(orgId);
  return rows.map((row) => JSON.parse(row.subscription_json) as PushSubscriptionRecord);
}