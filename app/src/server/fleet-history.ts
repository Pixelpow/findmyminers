/**
 * Historique de la flotte en tranches regulieres : graphiques du tableau de
 * bord et matrice des temperatures.
 *
 * Une tranche sans aucune mesure reste vide (null) au lieu d'etre lue comme
 * un zero : les courbes montrent le trou, plutot qu'une chute qui n'a pas eu
 * lieu ou une droite qui relie deux mesures eloignees de plusieurs heures.
 */
import { readDashboardConfig } from '@/server/miner-config';
import { readTelemetrySince, type MinerSnapshot } from '@/server/telemetry-store';
import { readMinerEvents } from '@/server/event-history';

export const HISTORY_RANGES = {
  '1h': 60 * 60 * 1000,
  '6h': 6 * 60 * 60 * 1000,
  '12h': 12 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  // Fiche d'un mineur seulement : au-dela de 48 h, un point toutes les 5 min.
  '30d': 30 * 24 * 60 * 60 * 1000,
} as const;

export type HistoryRange = keyof typeof HISTORY_RANGES;

export function isHistoryRange(value: unknown): value is HistoryRange {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(HISTORY_RANGES, value);
}

/** Pas « ronds » : une tranche commence toujours a une heure lisible. */
const STEP_MINUTES = [1, 2, 5, 10, 15, 20, 30, 60, 120, 180, 360];

export type HistoryEventKind = 'tuning' | 'power' | 'reboot' | 'guard';

export type HistoryEvent = {
  ts: number;
  kind: HistoryEventKind;
  /** Un nom par mineur concerne (deux mineurs peuvent porter le meme nom). */
  miners: string[];
  minerIds: string[];
  /** Valeurs envoyees par un reglage, sans doublon. */
  frequencyMHz?: number[];
  voltageMV?: number[];
  /** Reglage d'overclock annulable (page Overclock) ; `done` une fois annule. */
  revert?: { batch: string; done: boolean };
};

export type MinerHistory = {
  id: string;
  name: string;
  hashrate: (number | null)[];
  temp: (number | null)[];
  power: (number | null)[];
  /** Courbes de la fiche mineur, renvoyees seulement pour un mineur demande. */
  detail?: MinerHistoryDetail;
};

export type MinerHistoryDetail = {
  tempMax: (number | null)[];
  vrTemp: (number | null)[];
  fanRpm: (number | null)[];
  frequencyMHz: (number | null)[];
  coreVoltageMV: (number | null)[];
  expectedTHs: (number | null)[];
};

export type FleetHistory = {
  range: HistoryRange;
  /** Nombre de tranches demande (le decoupage reel peut en compter moins). */
  points: number;
  from: number;
  to: number;
  bucketMs: number;
  /** Debut de chaque tranche, en millisecondes. */
  buckets: number[];
  miners: MinerHistory[];
  fleet: {
    hashrate: (number | null)[];
    power: (number | null)[];
    tempMax: (number | null)[];
  };
  events: HistoryEvent[];
};

/** Decoupe la fenetre en `points` tranches au plus, d'un pas rond. */
export function historyFrame(range: HistoryRange, points: number, now = Date.now()) {
  const rangeMs = HISTORY_RANGES[range];
  const wanted = rangeMs / points;
  const stepMinutes = STEP_MINUTES.find((minutes) => minutes * 60_000 >= wanted) ?? STEP_MINUTES[STEP_MINUTES.length - 1];
  const bucketMs = stepMinutes * 60_000;
  const to = Math.ceil(now / bucketMs) * bucketMs;
  const count = Math.ceil(rangeMs / bucketMs);
  const from = to - count * bucketMs;
  return { bucketMs, from, to, buckets: Array.from({ length: count }, (_, i) => from + i * bucketMs) };
}

const round = (value: number, digits: number) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/** Moyenne par tranche ; null quand la tranche n'a recu aucune mesure. */
function averageByBucket(
  values: Array<{ ts: number; value: number }>,
  frame: { from: number; bucketMs: number; buckets: number[] },
  digits: number,
): (number | null)[] {
  const sums = new Array<number>(frame.buckets.length).fill(0);
  const counts = new Array<number>(frame.buckets.length).fill(0);
  for (const { ts, value } of values) {
    const index = Math.floor((ts - frame.from) / frame.bucketMs);
    if (index < 0 || index >= frame.buckets.length || !Number.isFinite(value)) continue;
    sums[index] += value;
    counts[index] += 1;
  }
  return sums.map((sum, i) => (counts[i] ? round(sum / counts[i], digits) : null));
}

/** Somme (ou maximum) des mineurs mesures dans chaque tranche. */
function combine(series: (number | null)[][], length: number, mode: 'sum' | 'max', digits: number): (number | null)[] {
  return Array.from({ length }, (_, i) => {
    let seen = false;
    let total = mode === 'sum' ? 0 : Number.NEGATIVE_INFINITY;
    for (const values of series) {
      const value = values[i];
      if (value == null) continue;
      seen = true;
      total = mode === 'sum' ? total + value : Math.max(total, value);
    }
    return seen ? round(total, digits) : null;
  });
}

/**
 * Evenements que les courbes annotent : ce qui change la production ou la
 * chaleur d'une machine. Les changements de pool n'y figurent pas — leur
 * valeur brute peut porter des identifiants.
 */
const EVENT_KINDS: Record<string, HistoryEventKind> = {
  'control-frequency': 'tuning',
  'control-voltage': 'tuning',
  'control-mode': 'tuning',
  'control-fan': 'tuning',
  'control-target-temp': 'tuning',
  'control-smart-speed': 'tuning',
  'oc-schedule': 'tuning',
  'night-mode-on': 'tuning',
  'night-mode-off': 'tuning',
  power: 'power',
  'power-schedule': 'power',
  'control-reboot': 'reboot',
  'auto-reboot': 'reboot',
  'oc-guard': 'guard',
};

/** Au-dela, les reperes se chevauchent et ne se lisent plus. */
const MAX_EVENTS = 12;

async function historyEvents(orgId: string, from: number, to: number, minerId?: string): Promise<HistoryEvent[]> {
  const groups = new Map<string, HistoryEvent & {
    names: Map<string, string>;
    freq: Set<number>;
    volt: Set<number>;
    revertBatch?: string;
    revertDone: boolean;
  }>();
  const applies: Array<{ ts: number; minerId: string; batch: string }> = [];
  const reverted = new Set<string>();
  for (const event of await readMinerEvents(orgId)) {
    if (event.category !== 'action' || event.ts < from || event.ts > to) continue;
    // Fiche d'un mineur : ses seuls evenements.
    if (minerId && event.minerId !== minerId) continue;
    // Reglages annulables et annulations, rattaches plus bas a leur repere.
    if (event.type === 'oc-apply' && typeof event.metadata?.batch === 'string') {
      applies.push({ ts: event.ts, minerId: event.minerId, batch: event.metadata.batch });
    }
    if (event.type === 'oc-revert' && typeof event.metadata?.revertOf === 'string') {
      reverted.add(`${event.metadata.revertOf}:${event.minerId}`);
    }
    const kind = EVENT_KINDS[event.type];
    if (!kind) continue;
    // Un reglage applique a toute la flotte part mineur par mineur, en
    // quelques secondes : une meme minute forme un seul repere.
    const key = `${kind}:${Math.floor(event.ts / 60_000)}`;
    let group = groups.get(key);
    if (!group) {
      group = { ts: event.ts, kind, miners: [], minerIds: [], names: new Map(), freq: new Set(), volt: new Set(), revertDone: true };
      groups.set(key, group);
    }
    // Par identifiant : quatre « Bitaxe » restent quatre mineurs.
    group.names.set(event.minerId || event.minerName, event.minerName || event.minerId);
    const value = Number(event.metadata?.value);
    if (Number.isFinite(value) && value > 0) {
      if (event.type === 'control-frequency') group.freq.add(value);
      if (event.type === 'control-voltage') group.volt.add(value);
    }
  }
  // Les commandes d'un reglage precedent sa trace « oc-apply » de quelques
  // secondes : meme minute, ou la precedente.
  for (const apply of applies) {
    const minute = Math.floor(apply.ts / 60_000);
    const group = [minute, minute - 1]
      .map((m) => groups.get(`tuning:${m}`))
      .find((candidate) => candidate?.names.has(apply.minerId));
    if (!group) continue;
    group.revertBatch = apply.batch;
    if (!reverted.has(`${apply.batch}:${apply.minerId}`)) group.revertDone = false;
  }
  return [...groups.values()]
    .sort((a, b) => a.ts - b.ts)
    .slice(-MAX_EVENTS)
    .map(({ ts, kind, names, freq, volt, revertBatch, revertDone }) => ({
      ts,
      kind,
      miners: [...names.values()],
      minerIds: [...names.keys()],
      ...(freq.size ? { frequencyMHz: [...freq].sort((a, b) => a - b) } : {}),
      ...(volt.size ? { voltageMV: [...volt].sort((a, b) => a - b) } : {}),
      ...(revertBatch ? { revert: { batch: revertBatch, done: revertDone } } : {}),
    }));
}

/** Moyenne par tranche d'une mesure complementaire, en ignorant les zeros (capteur absent). */
function seriesOf(
  samples: MinerSnapshot[],
  pick: (sample: MinerSnapshot) => number | undefined,
  frame: { from: number; bucketMs: number; buckets: number[] },
  digits: number,
): (number | null)[] {
  const values: Array<{ ts: number; value: number }> = [];
  for (const sample of samples) {
    const value = pick(sample);
    if (typeof value === 'number' && value > 0) values.push({ ts: sample.ts, value });
  }
  return averageByBucket(values, frame, digits);
}

function detailOf(samples: MinerSnapshot[], frame: { from: number; bucketMs: number; buckets: number[] }): MinerHistoryDetail {
  return {
    tempMax: seriesOf(samples, (s) => s.tempMax, frame, 1),
    vrTemp: seriesOf(samples, (s) => s.vrTemp, frame, 1),
    fanRpm: seriesOf(samples, (s) => s.fanRpm, frame, 0),
    frequencyMHz: seriesOf(samples, (s) => s.frequencyMHz, frame, 0),
    coreVoltageMV: seriesOf(samples, (s) => s.coreVoltageMV, frame, 0),
    expectedTHs: seriesOf(samples, (s) => s.expectedTHs, frame, 3),
  };
}

async function buildFleetHistory(orgId: string, range: HistoryRange, points: number, minerId?: string): Promise<FleetHistory> {
  const frame = historyFrame(range, points);
  const config = await readDashboardConfig(orgId);
  const enabled = config.miners.filter((miner) => miner.enabled && (!minerId || miner.id === minerId));

  const miners: MinerHistory[] = await Promise.all(enabled.map(async (miner) => {
    const samples = await readTelemetrySince(miner.id, orgId, frame.from);
    return {
      id: miner.id,
      name: miner.name,
      hashrate: averageByBucket(samples.map((s) => ({ ts: s.ts, value: s.hashrateTHs })), frame, 3),
      // 0 °C ou 0 W : capteur absent, pas une mesure.
      temp: averageByBucket(samples.filter((s) => s.tempAvg > 0).map((s) => ({ ts: s.ts, value: s.tempAvg })), frame, 1),
      power: averageByBucket(samples.filter((s) => s.powerW > 0).map((s) => ({ ts: s.ts, value: s.powerW })), frame, 1),
      ...(minerId ? { detail: detailOf(samples, frame) } : {}),
    };
  }));

  const length = frame.buckets.length;
  return {
    range,
    points,
    from: frame.from,
    to: frame.to,
    bucketMs: frame.bucketMs,
    buckets: frame.buckets,
    miners,
    fleet: {
      hashrate: combine(miners.map((m) => m.hashrate), length, 'sum', 3),
      power: combine(miners.map((m) => m.power), length, 'sum', 1),
      tempMax: combine(miners.map((m) => m.temp), length, 'max', 1),
    },
    events: await historyEvents(orgId, frame.from, frame.to, minerId),
  };
}

/** Le tableau de bord se rafraichit souvent ; l'historique, lui, bouge peu. */
const CACHE_TTL_MS = 30_000;
const cache = new Map<string, { at: number; data: FleetHistory }>();
const inFlight = new Map<string, Promise<FleetHistory>>();

/** Apres une action qui change les reperes (annulation) : relu au prochain appel. */
export function invalidateFleetHistory(orgId: string): void {
  for (const key of cache.keys()) if (key.startsWith(`${orgId}:`)) cache.delete(key);
}

export async function getFleetHistory(orgId: string, range: HistoryRange, points: number, minerId?: string): Promise<FleetHistory> {
  const key = `${orgId}:${range}:${points}:${minerId ?? ''}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.data;

  let pending = inFlight.get(key);
  if (!pending) {
    pending = buildFleetHistory(orgId, range, points, minerId)
      .then((data) => {
        cache.set(key, { at: Date.now(), data });
        return data;
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
  }
  return pending;
}

/**
 * Historique fictif pour DEMO_MODE : la flotte de demonstration, avec un trou
 * de mesure, un reglage annote et un mineur qui tombe en panne, pour que
 * chaque etat des graphiques soit visible.
 */
export async function buildDemoFleetHistory(range: HistoryRange, points: number, minerId?: string): Promise<FleetHistory> {
  const { DEMO_FLEET } = await import('@/server/demo-data');
  const frame = historyFrame(range, points);
  const length = frame.buckets.length;
  const gapFrom = Math.floor(length * 0.42);
  const gapTo = Math.floor(length * 0.52);
  const eventAt = Math.floor(length * 0.82);
  const tuned = DEMO_FLEET.fleet.filter((m) => m.online).slice(0, 3).map((m) => m.id);
  const wave = (i: number, seed: number) => Math.sin(i * 0.37 + seed) * 0.6 + Math.sin(i * 0.11 + seed * 2) * 0.4;

  const miners: MinerHistory[] = DEMO_FLEET.fleet.map((miner, k) => {
    const latest = miner.latest;
    const base = miner.online
      ? { hashrate: latest.hashrateTHs, temp: latest.tempAvg, power: latest.powerW }
      : { hashrate: 100, temp: 63, power: 2950 };
    const downFrom = miner.online ? length : Math.floor(length * 0.78);
    const slowed = tuned.includes(miner.id);
    const series = (value: number, spread: number, digits: number, eco: number) => frame.buckets.map((_, i) => {
      if ((i >= gapFrom && i < gapTo) || i >= downFrom) return null;
      const factor = slowed && i >= eventAt ? eco : 1;
      return round(Math.max(0, (value + wave(i, k + 1) * spread) * factor), digits);
    });
    return {
      id: miner.id,
      name: miner.name,
      hashrate: series(base.hashrate, base.hashrate * 0.03, 3, 0.86),
      temp: series(base.temp, 1.6, 1, 0.95),
      power: series(base.power, base.power * 0.01, 1, 0.8),
      ...(minerId === miner.id ? {
        detail: {
          tempMax: series(base.temp + 4, 1.8, 1, 0.95),
          vrTemp: series(base.temp + 9, 1.2, 1, 0.94),
          fanRpm: series(miner.fanRpm || 4200, 90, 0, 0.9),
          frequencyMHz: series(525, 0, 0, 485 / 525),
          coreVoltageMV: series(1150, 0, 0, 1100 / 1150),
          expectedTHs: series(base.hashrate * 1.02, 0, 3, 0.88),
        },
      } : {}),
    };
  }).filter((miner) => !minerId || miner.id === minerId);

  return {
    range,
    points,
    from: frame.from,
    to: frame.to,
    bucketMs: frame.bucketMs,
    buckets: frame.buckets,
    miners,
    fleet: {
      hashrate: combine(miners.map((m) => m.hashrate), length, 'sum', 3),
      power: combine(miners.map((m) => m.power), length, 'sum', 1),
      tempMax: combine(miners.map((m) => m.temp), length, 'max', 1),
    },
    events: minerId && !tuned.includes(minerId) ? [] : [{
      ts: frame.buckets[eventAt] + Math.round(frame.bucketMs * 0.4),
      kind: 'tuning',
      miners: DEMO_FLEET.fleet.filter((m) => tuned.includes(m.id) && (!minerId || m.id === minerId)).map((m) => m.name),
      minerIds: minerId ? [minerId] : tuned,
      frequencyMHz: [485],
      voltageMV: [1100],
      revert: { batch: DEMO_BATCH, done: demoReverted },
    }],
  };
}

/** Reglage annulable de la demonstration : l'annuler ne touche aucune machine. */
const DEMO_BATCH = 'demo';
let demoReverted = false;

export function isDemoTuningReverted(): boolean {
  return demoReverted;
}

export async function revertDemoTuning(batch: string, minerIds?: string[]) {
  if (batch !== DEMO_BATCH) return null;
  const { DEMO_FLEET } = await import('@/server/demo-data');
  // Comme en vrai : depuis la fiche d'un mineur, seul ce mineur est concerne.
  const tuned = DEMO_FLEET.fleet.filter((m) => m.online).slice(0, 3)
    .filter((m) => !minerIds || minerIds.includes(m.id));
  if (!tuned.length) return null;
  const already = demoReverted;
  demoReverted = true;
  return tuned.map((m) => (already
    ? { minerId: m.id, name: m.name, ok: false, error: 'Déjà annulé.' }
    : { minerId: m.id, name: m.name, ok: true, applied: '575 MHz / 1150 mV' }));
}
