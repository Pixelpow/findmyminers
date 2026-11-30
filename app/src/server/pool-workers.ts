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

/**
 * Pools solo dont on sait lire la liste publique des sessions.
 *
 * Rien n'est code en dur sur un pool particulier : l'endpoint est deduit de
 * l'adresse que les mineurs utilisent DEJA. Un utilisateur sur un pool absent
 * de cette table saisit simplement son URL dans les reglages.
 *
 * La cle est le domaine enregistrable, la valeur sait fabriquer l'URL de
 * l'API a partir de l'hote stratum complet.
 */
const KNOWN_POOL_APIS: Record<string, (host: string, domain: string) => string> = {
  'findmyblock.xyz': (host, domain) => {
    // « eu.bch.findmyblock.xyz » → l'API vit sur « bch.findmyblock.xyz » ;
    // le prefixe de region ne compte pas, le nom de chaine si.
    const labels = host.split('.').slice(0, -domain.split('.').length);
    const chain = labels.filter((l) => !REGION_LABELS.has(l.toLowerCase())).pop();
    return `https://${chain ? `${chain}.` : ''}${domain}/api/pool/miners`;
  },
};

const REGION_LABELS = new Set(['eu', 'us', 'na', 'ap', 'asia', 'www', 'stratum', 'pool', 'solo']);

/** Hote stratum → URL de l'API du pool, si on sait la deduire. */
export function poolApiForHost(stratumUrl: string): string | null {
  const match = stratumUrl.match(/^(?:[a-z+]+:\/\/)?([^:/]+)/i);
  const host = (match ? match[1] : stratumUrl).toLowerCase();
  for (const domain of Object.keys(KNOWN_POOL_APIS)) {
    if (host === domain || host.endsWith(`.${domain}`)) {
      return KNOWN_POOL_APIS[domain](host, domain);
    }
  }
  return null;
}

/**
 * Endpoints a interroger pour une flotte : ceux deduits des pools que les
 * mineurs utilisent, plus ceux saisis a la main.
 */
export function poolApisForFleet(poolUrls: string[], extra: string[] = []): string[] {
  const set = new Set<string>();
  for (const url of poolUrls) {
    const api = url && poolApiForHost(url);
    if (api) set.add(api);
  }
  for (const url of extra) {
    if (url.trim()) set.add(url.trim());
  }
  return [...set];
}

const CACHE_TTL_MS = 60_000;
/** Une entree de cache par endpoint : une flotte peut miner sur plusieurs pools. */
const cache = new Map<string, { at: number; workers: PoolWorker[] }>();

/** Apres un echec, on attend avant de reessayer : sinon chaque poll attendait 8 s. */
const FAILURE_BACKOFF_MS = 60_000;
const failedAt = new Map<string, number>();
const inFlight = new Map<string, Promise<PoolWorker[]>>();

/** Lit la liste des sessions d'un pool, avec un cache d'une minute. */
export async function fetchPoolWorkers(apiUrl: string, timeoutMs = 8000): Promise<PoolWorker[]> {
  const known = cache.get(apiUrl);
  if (known && Date.now() - known.at < CACHE_TTL_MS) return known.workers;
  if (Date.now() - (failedAt.get(apiUrl) ?? 0) < FAILURE_BACKOFF_MS) return known?.workers ?? [];

  let pending = inFlight.get(apiUrl);
  if (!pending) {
    pending = requestPoolWorkers(apiUrl, timeoutMs, known?.workers).finally(() => inFlight.delete(apiUrl));
    inFlight.set(apiUrl, pending);
  }
  return pending;
}

async function requestPoolWorkers(apiUrl: string, timeoutMs: number, previous?: PoolWorker[]): Promise<PoolWorker[]> {
  const known = previous ? { workers: previous } : undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(apiUrl, { signal: controller.signal });
    if (!response.ok) {
      failedAt.set(apiUrl, Date.now());
      return known?.workers ?? [];
    }
    const payload = await response.json();
    const workers: PoolWorker[] = Array.isArray(payload) ? payload : (payload?.miners ?? []);
    cache.set(apiUrl, { at: Date.now(), workers });
    failedAt.delete(apiUrl);
    return workers;
  } catch {
    failedAt.set(apiUrl, Date.now());
    // Pool injoignable : on garde la derniere liste connue plutot que de faire
    // disparaitre les mineurs observes a la moindre coupure reseau.
    return known?.workers ?? [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Meme lecture, sur plusieurs pools a la fois.
 *
 * Une flotte peut etre repartie entre plusieurs chaines : ici du BTC et du BCH.
 * Un pool en panne n'empeche pas les autres de repondre.
 */
export async function fetchPoolWorkersFrom(apiUrls: string[], timeoutMs = 8000): Promise<PoolWorker[]> {
  const unique = Array.from(new Set(apiUrls.filter((url) => url.trim())));
  if (unique.length === 0) return [];
  const lists = await Promise.all(unique.map((url) => fetchPoolWorkers(url, timeoutMs)));
  return lists.flat();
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

/** Mineur local, réduit à ce qui sert à l'appariement. */
/** Mineur local, reduit a ce qui sert a l'apparaiement. */
export type LocalRef = { wallet: string; name: string; hashrateTHs: number };

/**
 * Age maximal d'une session pour qu'elle compte comme vivante.
 *
 * Un pool garde en liste des sessions stratum mortes : un mineur qui redemarre
 * en laisse une derriere lui, a zero hashrate. Sans ce filtre, le tableau
 * affiche un fantome a cote de la machine bien vivante qui l'a laisse.
 */
const STALE_SESSION_MS = 15 * 60_000;

/** Un worker qui hashe vraiment, et qu'on a vu recemment. */
function isLive(worker: PoolWorker): boolean {
  if ((Number(worker.hashRate) || 0) <= 0) return false;
  const seenAt = Date.parse(worker.lastSeen);
  return !Number.isFinite(seenAt) || Date.now() - seenAt <= STALE_SESSION_MS;
}

/**
 * Workers du pool appartenant a l'utilisateur et absents de la flotte locale.
 *
 * L'apparaiement se fait d'abord par nom. Mais la plupart des firmwares laissent
 * le nom de worker par defaut - « worker » - si bien que plusieurs machines
 * partagent le meme nom sur le pool : impossible de les distinguer ainsi.
 *
 * On ne devine pas machine par machine. Pour un wallet donne, on classe les
 * workers du pool et les mineurs locaux par hashrate decroissant, puis on les
 * apparie rang par rang : le plus gros avec le plus gros, et ainsi de suite.
 * Seul le surplus - les workers sans equivalent local - est expose.
 *
 * Ce classement compte, parce que le pool publie une moyenne glissante qui
 * derive de la mesure instantanee locale. Un apparaiement par proximite de
 * valeur changeait de resultat a chaque rafraichissement, et les memes machines
 * apparaissaient puis disparaissaient du tableau. Le rang, lui, ne bouge pas.
 */
export function selectOwnWorkers(
  workers: PoolWorker[],
  wallets: Set<string>,
  locals: LocalRef[],
): ObservedMiner[] {
  if (wallets.size === 0) return [];

  const namedLocally = new Set(locals.map((local) => workerKey(local.wallet, local.name)));

  // Regroupement par wallet : on ne compare que ce qui est comparable.
  const mine = workers.filter((worker) => wallets.has(worker.walletAddress) && isLive(worker));
  const byWallet = new Map<string, PoolWorker[]>();
  for (const worker of mine) {
    const list = byWallet.get(worker.walletAddress);
    if (list) list.push(worker);
    else byWallet.set(worker.walletAddress, [worker]);
  }

  const seen = new Set<string>();
  const observed: ObservedMiner[] = [];

  for (const [wallet, group] of byWallet) {
    // Un nom de worker explicite qui correspond a une machine locale tranche
    // tout de suite : pas besoin de passer par le classement.
    const anonymous = group.filter((worker) => !namedLocally.has(workerKey(wallet, worker.name)));

    const localCount = locals.filter(
      (local) => local.wallet === wallet && !group.some((worker) => workerKey(wallet, worker.name) === workerKey(wallet, local.name)),
    ).length;

    const ranked = [...anonymous].sort(
      (a, b) => (Number(b.hashRate) || 0) - (Number(a.hashRate) || 0),
    );

    for (const worker of ranked.slice(localCount)) {
      const entry = toObserved(worker);
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      observed.push(entry);
    }
  }

  return observed.sort((a, b) => b.hashrateTHs - a.hashrateTHs);
}

/**
 * Le pool voit-il chaque mineur local ?
 *
 * Un mineur peut tourner, chauffer, afficher un hashrate, et ne rien envoyer a
 * personne : mauvaise adresse, worker qui pointe ailleurs, shares rejetees en
 * silence. La machine a l'air parfaite et ne mine pour personne. Le seul moyen
 * de le voir est de confronter ce que la machine dit a ce que le pool recoit.
 *
 * Rend un verdict par mineur : vu, pas vu, ou indetermine quand le pool de
 * cette machine n'expose pas de liste de sessions.
 */
export function poolSightings(
  workers: PoolWorker[],
  locals: Array<LocalRef & { id: string; watched: boolean }>,
): Record<string, boolean | null> {
  const live = workers.filter(isLive);
  const verdict: Record<string, boolean | null> = {};

  // Compte des sessions vivantes par wallet : un mineur ne peut etre « vu »
  // que si son wallet apparait du tout.
  const byWallet = new Map<string, PoolWorker[]>();
  for (const worker of live) {
    const list = byWallet.get(worker.walletAddress);
    if (list) list.push(worker);
    else byWallet.set(worker.walletAddress, [worker]);
  }

  for (const local of locals) {
    if (!local.watched) { verdict[local.id] = null; continue; }
    const group = byWallet.get(local.wallet) || [];
    if (group.length === 0) { verdict[local.id] = false; continue; }

    // Un nom explicite tranche. Sinon, le pool voit au moins autant de
    // sessions que la machine ne l'est elle-meme : on ne peut pas designer
    // laquelle, mais on sait que le wallet est bien actif.
    const named = group.some((w) => workerKey(local.wallet, w.name) === workerKey(local.wallet, local.name));
    verdict[local.id] = named || group.length > 0;
  }

  return verdict;
}

/**
 * L'API de ce pool a-t-elle deja repondu ? Tant que non (panne, protection
 * anti-robots), on ne sait rien de ses sessions : le verdict « vu par le
 * pool » doit rester indetermine, pas negatif.
 */
export function poolApiAnswered(apiUrl: string | null): boolean {
  return Boolean(apiUrl && cache.has(apiUrl));
}
