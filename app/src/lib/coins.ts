/**
 * La monnaie que mine une machine. Partage par l'interface
 * (components/CoinLogo) et le serveur (flotte, alertes, bilans).
 *
 * Trois indices, du plus sur au moins sur :
 *   1. l'adresse de paiement, quand son format ne laisse aucun doute
 *      (« bitcoincash:… », « ecash:… ») ;
 *   2. le nom donne au pool dans l'application et l'adresse du pool
 *      (« FindMyBlock · BCH », « eu.bch.… », « ecash ») ;
 *   3. a defaut, Bitcoin : c'est ce que mine la grande majorite des pools
 *      SHA-256, mais le resultat est alors marque « devine ».
 *
 * `Coin` ne compte que les monnaies dont l'application connait la difficulte
 * (chance de bloc, bilans) ; les autres sont « other », avec leur sigle.
 */

export type Coin = 'BTC' | 'BCH' | 'other';

export type CoinGuess = {
  coin: Coin;
  /** Sigle a afficher (« BTC », « XEC », « ECX »…), ou null si inconnu. */
  ticker: string | null;
  /** true : aucun indice, Bitcoin par defaut. */
  guessed: boolean;
};

/** Monnaies SHA-256 reconnues a leur nom, dans l'ordre ou on les cherche. */
const KEYWORDS: Array<[RegExp, string]> = [
  [/\b(xec|e-?cash)\b/, 'XEC'],
  [/\b(bch|bitcoin[ -]?cash)\b|bitcoincash/, 'BCH'],
  [/\b(bsv|bitcoin[ -]?sv)\b/, 'BSV'],
  [/\b(dgb|digibyte)\b/, 'DGB'],
  [/\b(fb|fractal)\b/, 'FB'],
  [/\b(btc|bitcoin)\b/, 'BTC'],
];

const toCoin = (ticker: string): Coin => (ticker === 'BTC' || ticker === 'BCH' ? ticker : 'other');

/** L'adresse de paiement, sans le nom de worker (« adresse.worker »). */
function walletOf(account?: string | null): string {
  return (account || '').trim().split('.')[0];
}

/** Monnaie d'apres le seul format de l'adresse, ou null s'il est ambigu. */
function tickerOfWallet(wallet: string): string | null {
  const lower = wallet.toLowerCase();
  if (lower.startsWith('bitcoincash:') || /^[qp][0-9a-z]{41}$/.test(lower)) return 'BCH';
  if (lower.startsWith('ecash:')) return 'XEC';
  if (lower.startsWith('dgb1')) return 'DGB';
  // « bc1… » n'existe que sur Bitcoin. Les adresses « 1… » et « 3… » sont
  // communes a Bitcoin, Bitcoin Cash et d'autres : elles ne disent rien.
  if (lower.startsWith('bc1')) return 'BTC';
  return null;
}

/**
 * Reconnait la monnaie minee.
 * `name` est le nom du pool dans le catalogue de l'application : un sigle
 * court (« ECX ») y est pris tel quel, c'est l'utilisateur qui l'a ecrit.
 */
export function detectCoin(input: { url?: string | null; wallet?: string | null; name?: string | null }): CoinGuess {
  const wallet = walletOf(input.wallet);
  const name = (input.name || '').trim();
  const text = `${name} ${input.url || ''}`.toLowerCase().replace(/[·_/:.]+/g, ' ');

  // Le nom et l'adresse du pool d'abord : « bc1… » sur un pool eCash ou ECX
  // est une adresse de paiement au format Bitcoin, pas du Bitcoin mine.
  for (const [pattern, ticker] of KEYWORDS) {
    if (ticker !== 'BTC' && pattern.test(text)) return { coin: toCoin(ticker), ticker, guessed: false };
  }
  // Un sigle court ecrit par l'utilisateur (« ECX », « XEC »).
  if (/^[A-Za-z]{2,5}$/.test(name) && !/^(pool|solo|main|test)$/i.test(name)) {
    const ticker = name.toUpperCase();
    return { coin: toCoin(ticker), ticker, guessed: false };
  }
  const byWallet = wallet ? tickerOfWallet(wallet) : null;
  if (byWallet && byWallet !== 'BTC') return { coin: toCoin(byWallet), ticker: byWallet, guessed: false };
  if (KEYWORDS[KEYWORDS.length - 1][0].test(text) || byWallet === 'BTC') return { coin: 'BTC', ticker: 'BTC', guessed: false };
  // MolePool sert plusieurs monnaies ; sans autre indice, c'etait du BCH.
  if (/molepool/.test(text)) return { coin: 'BCH', ticker: 'BCH', guessed: true };
  return { coin: 'BTC', ticker: 'BTC', guessed: true };
}

/** Monnaie minée par un pool, d'après son adresse seule (voir detectCoin). */
export function coinOfPool(url?: string | null): Coin {
  return detectCoin({ url }).coin;
}

/**
 * Entree du catalogue de pools qui correspond a ce qu'un mineur utilise : meme
 * adresse, et de preference meme identifiant.
 */
export function catalogEntryFor<T extends { url: string; username?: string }>(
  catalog: T[] | undefined,
  poolUrl?: string | null,
  account?: string | null,
): T | undefined {
  const norm = (value?: string | null) => (value || '').toLowerCase().replace(/^[a-z+]+:\/\//, '').replace(/\/+$/, '');
  const target = norm(poolUrl);
  if (!target || !catalog?.length) return undefined;
  const sameUrl = catalog.filter((entry) => norm(entry.url) === target);
  const wallet = walletOf(account).toLowerCase();
  return sameUrl.find((entry) => wallet && walletOf(entry.username).toLowerCase() === wallet) ?? sameUrl[0];
}

export const COIN_NAMES: Record<Coin, [string, string]> = {
  BTC: ['Bitcoin', 'Bitcoin'],
  BCH: ['Bitcoin Cash', 'Bitcoin Cash'],
  other: ['Autre monnaie', 'Other coin'],
};

/** Nom complet d'un sigle connu, pour les infobulles. */
export const TICKER_NAMES: Record<string, string> = {
  BTC: 'Bitcoin',
  BCH: 'Bitcoin Cash',
  XEC: 'eCash',
  BSV: 'Bitcoin SV',
  DGB: 'DigiByte',
  FB: 'Fractal Bitcoin',
};
