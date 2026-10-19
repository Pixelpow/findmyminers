/**
 * Server-side profitability calculator.
 * Fetches BTC price + difficulty from public APIs, caches results,
 * and computes net daily EUR based on hashrate, power, electricity cost, and pool fees.
 */

const BLOCK_REWARD_BTC = 3.125; // Post-halving 2024
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 min

type CryptoCache = {
  priceEur: number;
  priceUsd: number;
  difficulty: number;
  fetchedAt: number;
};

let cryptoCache: CryptoCache | null = null;

async function fetchWithTimeout(url: string, timeoutMs = 8000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Apres un echec, on attend avant de reessayer : sinon chaque poll attendait 8 s. */
const FAILURE_BACKOFF_MS = 60 * 1000;
let lastFailureAt = 0;
/** Une seule requete a la fois : les mineurs de la flotte la partagent. */
let inFlight: Promise<{ priceEur: number; priceUsd: number; difficulty: number }> | null = null;

export async function getCryptoData(): Promise<{ priceEur: number; priceUsd: number; difficulty: number }> {
  if (cryptoCache && Date.now() - cryptoCache.fetchedAt < CACHE_TTL_MS) {
    return { priceEur: cryptoCache.priceEur, priceUsd: cryptoCache.priceUsd, difficulty: cryptoCache.difficulty };
  }
  if (Date.now() - lastFailureAt < FAILURE_BACKOFF_MS) {
    return cryptoCache
      ? { priceEur: cryptoCache.priceEur, priceUsd: cryptoCache.priceUsd, difficulty: cryptoCache.difficulty }
      : { priceEur: 0, priceUsd: 0, difficulty: 1 };
  }
  if (!inFlight) {
    inFlight = fetchCryptoData().finally(() => { inFlight = null; });
  }
  return inFlight;
}

async function fetchCryptoData(): Promise<{ priceEur: number; priceUsd: number; difficulty: number }> {
  try {
    const [priceRes, diffRes] = await Promise.all([
      fetchWithTimeout('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd,eur'),
      fetchWithTimeout('https://blockchain.info/q/getdifficulty'),
    ]);

    if (!priceRes.ok || !diffRes.ok) {
      throw new Error('Crypto API returned non-OK status');
    }

    const priceData = await priceRes.json();
    const diffText = await diffRes.text();

    const priceEur = priceData?.bitcoin?.eur || 0;
    const priceUsd = priceData?.bitcoin?.usd || 0;
    const difficulty = parseFloat(diffText) || 1;

    cryptoCache = { priceEur, priceUsd, difficulty, fetchedAt: Date.now() };
    return { priceEur, priceUsd, difficulty };
  } catch {
    lastFailureAt = Date.now();
    // Return last cached data if available, otherwise defaults
    if (cryptoCache) {
      return { priceEur: cryptoCache.priceEur, priceUsd: cryptoCache.priceUsd, difficulty: cryptoCache.difficulty };
    }
    return { priceEur: 0, priceUsd: 0, difficulty: 1 };
  }
}

/**
 * Difficulte de Bitcoin Cash. Beaucoup de pools solo « bch » minent cette
 * chaine, environ 280 fois plus facile que Bitcoin : la loterie solo doit la
 * connaitre pour ne pas annoncer des chances fausses. Cache et echecs a part :
 * une panne de cette API ne touche pas le cours ni la difficulte Bitcoin.
 */
let bchCache: { difficulty: number; fetchedAt: number } | null = null;
let bchFailedAt = 0;
let bchInFlight: Promise<number | null> | null = null;

export async function getBchDifficulty(): Promise<number | null> {
  if (bchCache && Date.now() - bchCache.fetchedAt < CACHE_TTL_MS) return bchCache.difficulty;
  if (Date.now() - bchFailedAt < FAILURE_BACKOFF_MS) return bchCache?.difficulty ?? null;
  if (!bchInFlight) {
    bchInFlight = (async () => {
      try {
        const res = await fetchWithTimeout('https://api.blockchair.com/bitcoin-cash/stats');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json() as { data?: { difficulty?: number } };
        const difficulty = Number(json?.data?.difficulty);
        if (!(difficulty > 1)) throw new Error('difficulte illisible');
        bchCache = { difficulty, fetchedAt: Date.now() };
        return difficulty;
      } catch {
        bchFailedAt = Date.now();
        return bchCache?.difficulty ?? null;
      }
    })().finally(() => { bchInFlight = null; });
  }
  return bchInFlight;
}

export type ProfitabilityInput = {
  hashrateTHs: number;
  powerW: number;
  elecCostEurKwh: number;
  poolFeePct: number;
};

export type ProfitabilityResult = {
  dailyBtc: number;
  dailyGrossEur: number;
  dailyElecCostEur: number;
  dailyNetEur: number;
  monthlyNetEur: number;
  btcPriceEur: number;
  btcPriceUsd: number;
  difficulty: number;
};

export async function computeProfitability(input: ProfitabilityInput): Promise<ProfitabilityResult> {
  const crypto = await getCryptoData();

  const hashRateH = input.hashrateTHs * 1e12; // H/s
  const dailyBtc = crypto.difficulty > 1
    ? (hashRateH * 86400 * BLOCK_REWARD_BTC) / (crypto.difficulty * 4294967296)
    : 0;

  const poolFeeFactor = Math.max(0, 1 - input.poolFeePct / 100);
  const dailyGrossEur = dailyBtc * crypto.priceEur * poolFeeFactor;
  const dailyElecCostEur = (input.powerW * 24 / 1000) * input.elecCostEurKwh;
  const dailyNetEur = dailyGrossEur - dailyElecCostEur;
  const monthlyNetEur = dailyNetEur * 30;

  return {
    dailyBtc,
    dailyGrossEur,
    dailyElecCostEur,
    dailyNetEur,
    monthlyNetEur,
    btcPriceEur: crypto.priceEur,
    btcPriceUsd: crypto.priceUsd,
    difficulty: crypto.difficulty,
  };
}
