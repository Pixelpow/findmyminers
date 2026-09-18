/**
 * Mineurs vus côté pool.
 *
 * Certains appareils ne peuvent pas être interrogés sur le réseau local : le
 * firmware NerdNOS, par exemple, n'ouvre aucun port une fois configuré — il se
 * contente d'une connexion stratum sortante. Un scan ne les verra jamais.
 *
 * Le pool, lui, les voit. Ce module lit la liste publique des sessions d'un
 * pool solo et n'en garde que les workers dont le wallet appartient à
 * l'utilisateur. Les adresses des autres mineurs du pool ne sortent jamais
 * d'ici : le filtrage est fait côté serveur, avant toute réponse HTTP.
 *
 * Ces mineurs sont en lecture seule : sans accès local, aucune action de
 * pilotage n'est possible.
 */

export type PoolWorker = {
  sessionId: string;
  walletAddress: string;
  /** Nom du worker, soit le suffixe après le point dans « wallet.worker ». */
  name: string;
  /** Agent annoncé par le firmware : NerdMiner, NMMiner, bitaxe, THOR… */
  userAgent: string;
  miningMode: string;
  bestDifficulty: number;
  /** Hashrate en H/s tel que renvoyé par l'API du pool. */
  hashRate: number;
  /** Durée de la session stratum en cours, en secondes. Pas l'uptime machine. */
  onlineFor: number;
  lastSeen: string;
};

/** Forme normalisée exposée à l'interface. */
export type ObservedMiner = {
  id: string;
  name: string;
  walletAddress: string;
  userAgent: string;
  hashrateTHs: number;
  bestShare: number;
  sessionSeconds: number;
  lastSeen: number;
  /** Rappel explicite : donnée observée, pas interrogée. */
  source: 'pool';
};

export const DEFAULT_POOL_API = 'https://findmyblock.xyz/api/pool/miners';

const CACHE_TTL_MS = 60_000;
let cache: { at: number; url: string; workers: PoolWorker[] } | null = null;

/** Lit la liste des sessions du pool, avec un cache d'une minute. */
export async function fetchPoolWorkers(apiUrl = DEFAULT_POOL_API, timeoutMs = 8000): Promise<PoolWorker[]> {
  if (cache && cache.url === apiUrl && Date.now() - cache.at < CACHE_TTL_MS) {
    return cache.workers;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(apiUrl, { signal: controller.signal });
    if (!response.ok) return cache?.workers ?? [];
    const payload = await response.json();
    const workers: PoolWorker[] = Array.isArray(payload) ? payload : (payload?.miners ?? []);
    cache = { at: Date.now(), url: apiUrl, workers };
    return workers;
  } catch {
    // Pool injoignable : on garde la dernière liste connue plutôt que de faire
    // disparaître les mineurs observés à la moindre coupure réseau.
    return cache?.workers ?? [];
  } finally {
    clearTimeout(timer);
  }
}

/** Normalise un worker du pool. */
function toObserved(worker: PoolWorker): ObservedMiner {
  return {
    id: `pool-${worker.sessionId}`,
    name: worker.name || 'worker',
    walletAddress: worker.walletAddress,
    userAgent: worker.userAgent || 'inconnu',
    hashrateTHs: (Number(worker.hashRate) || 0) / 1e12,
    bestShare: Number(worker.bestDifficulty) || 0,
    sessionSeconds: Number(worker.onlineFor) || 0,
    lastSeen: Date.parse(worker.lastSeen) || Date.now(),
    source: 'pool',
  };
}

/**
 * Workers du pool appartenant à l'utilisateur et absents de la flotte locale.
 *
 * `localKeys` contient les couples « wallet|worker » déjà interrogés en direct :
 * un mineur lu localement ne doit pas apparaître une seconde fois.
 */
export function workerKey(wallet: string, name: string): string {
  // « THOR X1 » en local, « ThorX1 » côté pool : on compare sur les seuls
  // caractères alphanumériques, sinon le même appareil apparaît deux fois.
  return `${wallet}|${(name || '').toLowerCase().replace(/[^a-z0-9]/g, '')}`;
}

export function selectOwnWorkers(
  workers: PoolWorker[],
  wallets: Set<string>,
  localKeys: Set<string>,
): ObservedMiner[] {
  if (wallets.size === 0) return [];
  return workers
    .filter((worker) => wallets.has(worker.walletAddress))
    .filter((worker) => !localKeys.has(workerKey(worker.walletAddress, worker.name)))
    .map(toObserved)
    .sort((a, b) => b.hashrateTHs - a.hashrateTHs);
}
